// Edge Function nfe-email — lógica (o index.ts só liga no Deno.serve).
//
// Entrega a NF-e ao destinatário por e-mail (Etapa 8), pelo SMTP do provedor
// da empresa (Hostinger), com cópia oculta para a empresa.
//
// Entrada (x-fiscal-secret), uma de duas:
//   MANUAL      { documentoId, destinatario, usuarioId } — o destinatário foi
//               conferido pela pessoa na tela;
//   AUTOMÁTICO  { documentoId, automatico: true } — disparado pelas Edges que
//               mudam o status (_shared/email-automatico.ts) quando a nota fica
//               autorizada/cancelada (Etapa 8.4). Só com NFE_EMAIL_AUTOMATICO
//               = "true"; destinatário = e-mail do cadastro do cliente (sem
//               ele, registra NFE_EMAIL_SEM_DESTINATARIO e não envia); manda
//               UMA vez por tipo — o manual continua disponível.
// O resto vem do banco.
//
// Fluxo:
//   1. regras (_shared/nfe-email.ts): autorizada → DANFE + XML autorizado;
//      cancelada → XML do cancelamento + XML autorizado + DANFE cancelado;
//      nada em andamento nem repetido há pouco;
//   2. anexos pelas MESMAS Edges nfe-xml / nfe-danfe (no próprio processo):
//      os XMLs guardados e conferidos, o DANFE gerado deles. Falhou = nada
//      é enviado nem registrado;
//   3. registro 'enviando' + auditoria NFE_EMAIL_SOLICITADO (o índice único
//      barra dois envios simultâneos do mesmo documento);
//   4. SMTP, uma vez (nunca repete sozinho);
//   5. resultado gravado uma vez (enviado / recusado / incerto) + auditoria.
//
// Logs: documentoId, resultado e tamanhos. Nunca o e-mail completo, a senha,
// o conteúdo da mensagem ou o x-fiscal-secret.

import type postgres from 'npm:postgres@3.4.9';
import { exigeChamadaInterna, json } from '../_shared/fiscal.ts';
import { montaMime, type AnexoEmail } from '../_shared/email-mime.ts';
import {
  SOLICITANTE_AUTOMATICO,
  conteudoEmail,
  emailAutomaticoHabilitado,
  jaEnviadoAutomatico,
  lePedidoEmail,
  lePedidoEmailAutomatico,
  mascaraEmail,
  planoEmail,
  recusaEnvioRepetido,
  type EnvioRecente,
  type TipoEnvioEmail,
} from '../_shared/nfe-email.ts';
import { validaEmail } from '../_shared/email-mime.ts';
import { enviarSmtp, type ConfigSmtp } from '../_shared/smtp.ts';
import { criaHandlerXml, type DepsXml } from '../nfe-xml/handler.ts';
import { criaHandlerDanfe } from '../nfe-danfe/handler.ts';

export interface DepsEmail extends DepsXml {
  /** null = SMTP não configurado (Secrets ausentes): recusa sem tentar. */
  smtp: ConfigSmtp | null;
  remetente: { email: string; nome: string };
  /** Cópia oculta para a empresa (só no envelope). */
  copia: string | null;
  /** Para onde o cliente responde. */
  responderPara: string | null;
  /** Valor CRU de NFE_EMAIL_AUTOMATICO, lido a cada pedido. Ausente = automático desligado. */
  flagAutomatico?: () => string | undefined;
  agora?: () => Date;
}

const ATOR = { user_name: 'Edge nfe-email', user_agent: 'supabase-edge/nfe-email' };

interface Doc {
  id: string; status: string; ambiente: string; invoiceId: string | null; chaveAcesso: string | null;
  numero: number | null; serie: number | null; valorTotal: string | null; emitidaEm: Date | null; canceladaEm: Date | null;
  clienteId: string | null; emailSnapshot: string | null;
}

const enc = new TextEncoder();
const sha256Hex = async (b: Uint8Array) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(b)))).map((x) => x.toString(16).padStart(2, '0')).join('');

export function criaHandlerEmail(deps: DepsEmail) {
  const log = deps.log ?? ((linha: string) => console.log(linha));
  const agora = deps.agora ?? (() => new Date());
  const handlerXml = criaHandlerXml(deps);
  const handlerDanfe = criaHandlerDanfe(deps);
  const falha = (httpStatus: number, motivo: string, mensagem: string) => json({ tipo: 'recusado', motivo, mensagem }, httpStatus);

  /** Chama a nfe-xml / nfe-danfe no próprio processo, com a mesma autenticação. */
  const interno = (req: Request, h: (r: Request) => Promise<Response>, corpo: unknown) =>
    h(new Request(req.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-fiscal-secret': req.headers.get('x-fiscal-secret') ?? '' },
      body: JSON.stringify(corpo),
    }));

  async function xmlDe(req: Request, corpo: Record<string, string>, nome: string): Promise<AnexoEmail | string> {
    const r = await interno(req, handlerXml, corpo);
    const j = (await r.json().catch(() => null)) as { tipo?: string; xml?: string; mensagem?: string } | null;
    if (r.status !== 200 || j?.tipo !== 'ok' || typeof j.xml !== 'string') return j?.mensagem ?? 'XML indisponível.';
    return { nome, tipo: 'application/xml', conteudo: enc.encode(j.xml) };
  }

  async function danfeDe(req: Request, documentoId: string, nome: string): Promise<AnexoEmail | string> {
    const r = await interno(req, handlerDanfe, { documentoId });
    if (r.status !== 200 || !(r.headers.get('content-type') ?? '').startsWith('application/pdf')) {
      const j = (await r.json().catch(() => null)) as { mensagem?: string } | null;
      return j?.mensagem ?? 'DANFE indisponível.';
    }
    return { nome, tipo: 'application/pdf', conteudo: new Uint8Array(await r.arrayBuffer()) };
  }

  return async function handler(req: Request): Promise<Response> {
    const inicio = Date.now();
    const barrada = exigeChamadaInterna(req);
    if (barrada) return falha(barrada.status, 'chamada_recusada', 'Chamada interna recusada.');
    const sql = deps.sql;
    if (!sql || !deps.smtp) return falha(503, 'nao_configurado', 'Envio de e-mail não configurado no servidor.');

    let corpo: unknown;
    try {
      corpo = await req.json();
    } catch {
      return falha(400, 'corpo_invalido', 'Corpo inválido.');
    }
    const auto = lePedidoEmailAutomatico(corpo);
    const manual = auto ? null : lePedidoEmail(corpo);
    if (!auto && !manual) return falha(400, 'corpo_invalido', 'Envie { documentoId, destinatario (e-mail válido), usuarioId }.');
    // O automático só roda com a trava dele; desligado não é erro.
    if (auto && !emailAutomaticoHabilitado(deps.flagAutomatico?.())) return json({ tipo: 'ignorado', motivo: 'automatico_desligado' });

    const documentoId = (auto ?? manual)!.documentoId;
    const [doc] = await sql<Doc[]>`
      select id, status, ambiente, invoice_id as "invoiceId", chave_acesso as "chaveAcesso", numero, serie,
             valor_total as "valorTotal", emitida_em as "emitidaEm", cancelada_em as "canceladaEm",
             snapshot->'destinatario'->>'clienteId' as "clienteId", snapshot->'destinatario'->>'email' as "emailSnapshot"
        from nfe_documentos where id = ${documentoId}`;
    if (!doc) return falha(404, 'nao_encontrado', 'Documento não encontrado.');
    const plano = planoEmail(doc);
    if ('recusa' in plano) return falha(409, 'estado', plano.recusa);

    const recentes = await sql<(EnvioRecente & { tipo: TipoEnvioEmail })[]>`
      select tipo, destinatario, status, criado_em as "criadoEm" from nfe_envios_email
       where documento_id = ${doc.id} order by criado_em desc limit 20`;

    let destinatario: string;
    let usuarioId: string;
    if (auto) {
      if (jaEnviadoAutomatico(recentes, plano.tipo)) return json({ tipo: 'ignorado', motivo: 'ja_enviado' });
      const UUID = /^[0-9a-f-]{36}$/i;
      const [cli] = doc.clienteId && UUID.test(doc.clienteId)
        ? await sql<{ email: string | null }[]>`select email from clientes where id = ${doc.clienteId}`
        : [];
      const email = validaEmail(cli?.email ?? null) ?? validaEmail(doc.emailSnapshot);
      if (!email) {
        await sql`
          insert into audit_logs (tabela, registro_id, acao, dados_novos, user_id, user_name, user_agent)
          values ('nfe_documentos', ${doc.id}, 'UPDATE', ${sql.json({ evento: 'NFE_EMAIL_SEM_DESTINATARIO', tipo: plano.tipo })},
                  ${null}, ${ATOR.user_name}, ${ATOR.user_agent})`;
        log(`[nfe-email] documento=${doc.id} automatico=sem_email`);
        return json({ tipo: 'ignorado', motivo: 'sem_email' });
      }
      destinatario = email;
      usuarioId = SOLICITANTE_AUTOMATICO;
    } else {
      destinatario = manual!.destinatario;
      usuarioId = manual!.usuarioId;
      const repetido = recusaEnvioRepetido(recentes, destinatario, agora().getTime());
      if (repetido) return falha(409, 'repetido', repetido);
    }
    const p = { documentoId: doc.id, destinatario, usuarioId };

    // ── Anexos (nada é enviado nem registrado se faltar algum) ─────────────
    const chave = doc.chaveAcesso!;
    const pedidos = plano.tipo === 'autorizacao'
      ? [xmlDe(req, { documentoId: doc.id }, `${chave}-procNFe.xml`), danfeDe(req, doc.id, `DANFE-${chave}.pdf`)]
      : [
        xmlDe(req, { documentoId: doc.id, tipo: 'cancelamento' }, `${chave}-procEventoNFe-cancelamento.xml`),
        xmlDe(req, { documentoId: doc.id }, `${chave}-procNFe.xml`),
        danfeDe(req, doc.id, `DANFE-${chave}-CANCELADA.pdf`),
      ];
    const obtidos = await Promise.all(pedidos);
    const erroAnexo = obtidos.find((a): a is string => typeof a === 'string');
    if (erroAnexo !== undefined) {
      log(`[nfe-email] documento=${doc.id} resultado=sem_anexo`);
      return falha(502, 'anexo', `Não foi possível preparar os anexos: ${erroAnexo}`);
    }
    const anexos = obtidos as AnexoEmail[];
    const resumoAnexos = await Promise.all(anexos.map(async (a) => ({ nome: a.nome, tipo: a.tipo, sha256: await sha256Hex(a.conteudo), bytes: a.conteudo.length })));

    // ── Mensagem ───────────────────────────────────────────────────────────
    const dominio = deps.remetente.email.split('@')[1] ?? 'localhost';
    const messageId = `${crypto.randomUUID()}@${dominio}`;
    const c = conteudoEmail({
      tipo: plano.tipo, ambiente: doc.ambiente, emitente: deps.remetente.nome, numero: doc.numero, serie: doc.serie,
      chaveAcesso: chave, valorTotal: doc.valorTotal, emitidaEm: doc.emitidaEm, canceladaEm: doc.canceladaEm, contato: deps.responderPara,
    });
    const mime = montaMime({
      de: deps.remetente, para: p.destinatario, responderPara: deps.responderPara, assunto: c.assunto,
      texto: c.texto, html: c.html, anexos, messageId, data: agora(),
    });

    // ── Registro antes do envio ──────────────────────────────────────────────
    let envioId: string;
    try {
      envioId = await sql.begin(async (tx) => {
        const [linha] = await tx<{ id: string }[]>`
          insert into nfe_envios_email (documento_id, tipo, destinatario, copia, anexos, solicitado_por)
          values (${doc.id}, ${plano.tipo}, ${p.destinatario}, ${deps.copia}, ${tx.json(resumoAnexos as postgres.JSONValue)}, ${p.usuarioId})
          returning id`;
        await tx`
          insert into audit_logs (tabela, registro_id, acao, dados_novos, user_id, user_name, user_agent)
          values ('nfe_documentos', ${doc.id}, 'UPDATE',
                  ${tx.json({ evento: 'NFE_EMAIL_SOLICITADO', envio_id: linha.id, tipo: plano.tipo, destinatario: mascaraEmail(p.destinatario), anexos: resumoAnexos.map((a) => a.nome), automatico: !!auto })},
                  ${auto ? null : p.usuarioId}, ${ATOR.user_name}, ${ATOR.user_agent})`;
        return linha.id;
      });
    } catch (err) {
      if ((err as { code?: string })?.code === '23505') return falha(409, 'em_andamento', 'Já existe um envio desta NF-e em andamento. Aguarde o resultado.');
      throw err;
    }

    // ── Envio (uma vez) ──────────────────────────────────────────────────────
    const envelope = [p.destinatario, ...(deps.copia && deps.copia !== p.destinatario ? [deps.copia] : [])];
    const r = await enviarSmtp(deps.smtp, { de: deps.remetente.email, para: envelope, dados: mime });
    const status = r.tipo;
    const evento = status === 'enviado' ? 'NFE_EMAIL_ENVIADO' : status === 'recusado' ? 'NFE_EMAIL_RECUSADO' : 'NFE_EMAIL_INCERTO';
    const resposta = r.tipo === 'enviado' ? r.resposta : `${r.etapa}: ${r.mensagem}`;
    await sql.begin(async (tx) => {
      await tx`
        update nfe_envios_email set status = ${status}, message_id = ${status === 'enviado' ? messageId : null},
               resposta = ${resposta.slice(0, 300)}, concluido_em = now()
         where id = ${envioId} and status = 'enviando'`;
      await tx`
        insert into audit_logs (tabela, registro_id, acao, dados_novos, user_id, user_name, user_agent)
        values ('nfe_documentos', ${doc.id}, 'UPDATE',
                ${tx.json({ evento, envio_id: envioId, tipo: plano.tipo, destinatario: mascaraEmail(p.destinatario), automatico: !!auto, ...(r.tipo !== 'enviado' ? { etapa: r.etapa } : {}) })},
                ${auto ? null : p.usuarioId}, ${ATOR.user_name}, ${ATOR.user_agent})`;
    });
    log(`[nfe-email] documento=${doc.id} envio=${envioId} ${auto ? 'automatico' : 'manual'} resultado=${status} anexos=${anexos.length} bytes=${mime.length} ms=${Date.now() - inicio}`);

    if (r.tipo === 'enviado') return json({ tipo: 'enviado', envioId, destinatario: p.destinatario, copia: deps.copia, anexos: resumoAnexos.map((a) => a.nome) });
    if (r.tipo === 'recusado') return json({ tipo: 'recusado', motivo: 'smtp', mensagem: `O servidor de e-mail recusou o envio (${r.etapa}): ${r.mensagem}`, envioId });
    return json({ tipo: 'incerto', envioId, mensagem: 'Não foi possível confirmar se o e-mail foi aceito pelo servidor. Confira a caixa do financeiro antes de reenviar.' });
  };
}
