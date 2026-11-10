// Edge Function nfe-webhook — lógica (o index.ts só liga no Deno.serve).
//
// Endpoint público que recebe os eventos da Notaas (nfe.issued, nfe.error,
// nfe.cancelled), registra a entrega em nfe_eventos e aplica ao documento.
//
// Segurança (Parte 1, mantida):
//   - fail closed: sem NOTAAS_WEBHOOK_SECRET, toda entrega é recusada (503);
//   - HMAC-SHA256 do corpo BRUTO no header X-Notaas-Signature (`sha256=<hex>`
//     ou só `<hex>`), conferido antes de qualquer JSON.parse;
//   - corpo acima de LIMITE_BYTES é recusado sem ser lido por inteiro.
//
// Confiança nos dados (E4.2):
//   - o documento é achado SÓ por data.invoiceId = nfe_documentos.invoice_id
//     (gravado pela nossa emissão). O webhook nunca cria vínculo novo nem troca
//     o vínculo de um documento; invoiceId desconhecido fica registrado como
//     evento órfão (nfe_documento_id nulo, processado_em nulo) para conciliação;
//   - só campos conhecidos são lidos e guardados (lista fechada, texto limpo e
//     cortado); campo extra é descartado;
//   - a regra de estado é a mesma da consulta de status (_shared/nfe-estado.ts):
//     monotônica, dados da autorização gravados uma vez.
//
// Idempotência: delivery_id é UNIQUE. Entrega repetida (ou 10 simultâneas)
// encontra o evento já processado e não reaplica nada. Sem deliveryId, a
// máquina de estados ainda garante o mesmo resultado final.
//
// Qualquer resposta >= 400 faz a Notaas tentar de novo (até 5 vezes): só
// falha transitória de banco responde 500. O resto é 2xx/4xx definitivo.

import type postgres from 'npm:postgres@3.4.9';
import { assinaturaNotaasValida, descreveAssinatura } from '../_shared/assinatura.ts';
import { json } from '../_shared/fiscal.ts';
import { chaveValida, dataIsoValida, inteiroEntre, limpaExterno, protocoloValido, type InformeNotaas } from '../_shared/nfe-estado.ts';
import { aplicaInforme, type AtorEdge } from '../_shared/persistencia-nfe.ts';
import { pedeEmailAutomatico } from '../_shared/email-automatico.ts';

export interface DepsWebhook {
  sql: postgres.Sql | null;
  segredo: string;
  log?: (linha: string) => void;
  /** Etapa 8.4: chamado DEPOIS de gravar quando a nota fica autorizada/cancelada (envio automático do e-mail). */
  aoAutorizarOuCancelar?: (documentoId: string) => void;
}

export const LIMITE_BYTES = 64 * 1024;
const EVENTOS: Record<string, InformeNotaas['status']> = { 'nfe.issued': 'issued', 'nfe.error': 'error', 'nfe.cancelled': 'cancelled' };
const ATOR: AtorEdge = { user_id: null, user_name: 'Notaas webhook', user_agent: 'supabase-edge/nfe-webhook' };
const ID = /^[A-Za-z0-9_-]{1,200}$/;

/** O que se guarda da entrega: lista fechada, texto limpo. Nunca o corpo cru. */
function sanitizaEntrega(bruto: Record<string, unknown>, data: Record<string, unknown>, segredo: string) {
  const texto = (v: unknown, max = 200) => {
    const t = limpaExterno(v, max);
    return t && segredo ? t.split(segredo).join('[redacted]') : t;
  };
  return {
    event: texto(bruto.event, 50),
    deliveryId: texto(bruto.deliveryId),
    timestamp: dataIsoValida(bruto.timestamp),
    data: {
      invoiceId: typeof data.invoiceId === 'string' && ID.test(data.invoiceId) ? data.invoiceId : null,
      chaveAcesso: chaveValida(data.chaveAcesso),
      nProt: protocoloValido(data.nProt),
      cStat: inteiroEntre(data.cStat, 1, 999),
      xMotivo: texto(data.xMotivo, 500),
      dhRecbto: dataIsoValida(data.dhRecbto),
      tpAmb: (data.tpAmb === 1 || data.tpAmb === 2 ? data.tpAmb : null) as 1 | 2 | null,
      errorMessage: texto(data.errorMessage, 500),
    },
  };
}

type Entrega = ReturnType<typeof sanitizaEntrega>;

function informeDe(evento: string, e: Entrega): InformeNotaas | null {
  const status = EVENTOS[evento];
  const d = e.data;
  // Autorização sem chave de acesso legível não é aplicada.
  if (status === 'issued' && !d.chaveAcesso) return null;
  return {
    origem: 'webhook',
    status,
    tpAmb: d.tpAmb,
    chaveAcesso: d.chaveAcesso,
    protocolo: d.nProt,
    codigoStatus: d.cStat,
    motivo: d.xMotivo,
    dataAutorizacao: d.dhRecbto,
    mensagemErro: d.errorMessage,
  };
}

export function criaHandlerWebhook(deps: DepsWebhook) {
  const log = deps.log ?? ((linha: string) => console.log(linha));
  const responde = (corpo: Record<string, unknown>, status = 200) => json(corpo, status);

  return async function handler(req: Request): Promise<Response> {
    if (req.method !== 'POST') return responde({ error: 'Método não permitido.' }, 405);
    if (!deps.segredo) {
      log('[nfe-webhook] NOTAAS_WEBHOOK_SECRET não configurado; entrega recusada');
      return responde({ error: 'Webhook não configurado.' }, 503);
    }
    const tamanhoDeclarado = Number(req.headers.get('content-length') ?? '0');
    if (tamanhoDeclarado > LIMITE_BYTES) return responde({ error: 'Corpo grande demais.' }, 413);
    const corpo = await req.text();
    if (corpo.length > LIMITE_BYTES) return responde({ error: 'Corpo grande demais.' }, 413);

    const assinatura = req.headers.get('x-notaas-signature');
    if (!(await assinaturaNotaasValida(deps.segredo, corpo, assinatura))) {
      // só o formato (prefixo/tipo/tamanho), nunca o valor do header ou do segredo
      log(`[nfe-webhook] assinatura recusada: ${descreveAssinatura(assinatura)} corpo=${corpo.length}B`);
      return responde({ error: 'Assinatura inválida.' }, 401);
    }

    let bruto: unknown;
    try {
      bruto = JSON.parse(corpo);
    } catch {
      return responde({ error: 'Corpo inválido.' }, 400);
    }
    if (!bruto || typeof bruto !== 'object' || Array.isArray(bruto)) return responde({ error: 'Corpo inválido.' }, 400);
    const b = bruto as Record<string, unknown>;
    const evento = typeof b.event === 'string' ? b.event : req.headers.get('x-notaas-event') ?? '';
    if (!evento || evento.length > 50) return responde({ error: 'Evento ausente.' }, 400);
    if (!(evento in EVENTOS)) {
      // nfce.* e eventos futuros: 200 para a Notaas não insistir, sem gravar.
      return responde({ recebido: true, resultado: 'ignorado', evento: limpaExterno(evento, 50) });
    }
    const data = b.data && typeof b.data === 'object' && !Array.isArray(b.data) ? (b.data as Record<string, unknown>) : {};
    const entrega = sanitizaEntrega(b, data, deps.segredo);
    const deliveryId = entrega.deliveryId;
    const invoiceId = entrega.data.invoiceId;

    const sql = deps.sql;
    if (!sql) return responde({ error: 'Webhook não configurado.' }, 503);

    try {
      const resultado = await sql.begin(async (tx) => {
        // 1. Registro da entrega (dedup por delivery_id).
        const [novo] = await tx<{ id: string }[]>`
          insert into nfe_eventos (invoice_id, evento, delivery_id, payload, assinatura_verificada)
          values (${invoiceId}, ${evento}, ${deliveryId}, ${tx.json(entrega)}, true)
          on conflict (delivery_id) do nothing
          returning id`;
        let eventoId = novo?.id;
        if (!eventoId) {
          const [existente] = await tx<{ id: string; processado_em: Date | null }[]>`
            select id, processado_em from nfe_eventos where delivery_id = ${deliveryId} for update`;
          if (existente.processado_em) return { resultado: 'duplicado' as const };
          eventoId = existente.id;
        }

        // 2. Documento: só pelo invoiceId que a nossa emissão gravou.
        if (!invoiceId) return { resultado: 'sem_invoice' as const };
        const [doc] = await tx<{ id: string }[]>`select id from nfe_documentos where invoice_id = ${invoiceId}`;
        if (!doc) return { resultado: 'orfao' as const };
        await tx`update nfe_eventos set nfe_documento_id = ${doc.id} where id = ${eventoId}`;

        // 3. Aplicação (mesma regra da consulta de status).
        const informe = informeDe(evento, entrega);
        let aplicado = 'incompleto';
        let disparaEmail = false;
        if (informe) {
          const r = await aplicaInforme(tx, doc.id, informe, ATOR, { auditoriaExtra: { delivery_id: deliveryId } });
          if (r.tipo === 'conflito') {
            aplicado = `conflito:${r.motivo}`;
            await tx`
              insert into audit_logs (tabela, registro_id, acao, dados_novos, user_id, user_name, user_agent)
              values ('nfe_documentos', ${doc.id}, 'UPDATE',
                      ${tx.json({ evento: 'NFE_WEBHOOK_REJEITADO', motivo: r.motivo, delivery_id: deliveryId, evento_notaas: evento })},
                      ${ATOR.user_id}, ${ATOR.user_name}, ${ATOR.user_agent})`;
          } else if (r.tipo === 'aplicado') {
            aplicado = r.decisao;
            disparaEmail = pedeEmailAutomatico(r.alterado, r.statusDepois);
          }
        }
        await tx`update nfe_eventos set processado_em = now() where id = ${eventoId}`;
        return { resultado: 'processado' as const, documentoId: doc.id, aplicado, disparaEmail };
      });
      if ('disparaEmail' in resultado && resultado.disparaEmail) deps.aoAutorizarOuCancelar?.(resultado.documentoId);
      log(`[nfe-webhook] evento=${evento} resultado=${resultado.resultado}${'aplicado' in resultado ? ` aplicado=${resultado.aplicado} documento=${resultado.documentoId}` : ''}`);
      const { disparaEmail: _d, ...publico } = resultado as typeof resultado & { disparaEmail?: boolean };
      return responde({ recebido: true, evento, deliveryId, ...publico });
    } catch (err) {
      const codigo = (err as { code?: string })?.code ?? '';
      log(`[nfe-webhook] falha ao registrar evento=${evento} codigo=${codigo || 'desconhecido'}`);
      // 500 de propósito: falha transitória de banco deve ser reentregue.
      return responde({ error: 'Falha ao registrar o evento.' }, 500);
    }
  };
}
