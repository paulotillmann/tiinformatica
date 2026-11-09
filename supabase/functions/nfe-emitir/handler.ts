// Edge Function nfe-emitir — lógica (o index.ts só liga no Deno.serve).
//
// Entrada: { documentoId } e mais nada. Payload, valores, ambiente e status
// vêm do banco (nfe_documentos), nunca do chamador.
//
// Divisão com o Next (E3/E4.1):
//   - o Next prepara, confere o hash, cria o documento e REIVINDICA o envio
//     (envio_iniciado_em). Só o vencedor chama esta função;
//   - aqui se confirma a reivindicação, recalcula o hash do payload gravado e
//     ADQUIRE o processamento (envio_processando_em: NULL → now(), UPDATE
//     atômico que repete as condições de envio). Só uma execução adquire; as
//     outras recebem 409 sem chamar a Notaas. Durante a chamada normal,
//     envio_incerto continua false;
//   - o resultado é gravado junto com a liberação do marcador, e só pela
//     execução que o adquiriu (a escrita confere o valor do marcador);
//   - com o 202, a PRÓPRIA função grava invoice_id/status/auditoria numa
//     transação ANTES de responder. Se o Next cair depois, nada se perde.
//
// Nunca há reenvio automático: timeout/5xx/resposta ilegível deixam o
// documento em submitting + envio_incerto = true. Se a função cair entre a
// aquisição e o registro, o marcador fica: o documento segue bloqueado (não
// há expiração) até conciliação explícita.
//
// Logs: só documentoId, tipo de resultado, HTTP e duração. Nunca payload,
// cabeçalhos, API key ou x-fiscal-secret.

import type postgres from 'npm:postgres@3.4.9';
import { exigeChamadaInterna, json } from '../_shared/fiscal.ts';
import { jsonCanonico, sha256Hex } from '../_shared/json-canonico.ts';
import { emitirNaNotaas, limpaTexto, type ConfigNotaas, type ResultadoEmissaoNotaas } from '../_shared/notaas.ts';
import { consultarAmbienteNotaas, type ConfigNotaasOrg } from '../_shared/notaas-org.ts';
import { ambienteDiverge, producaoAutorizada, rotuloAmbiente, SQL_DOCUMENTO_COM_AMBIENTE_DIVERGENTE, tpAmbEsperado } from '../_shared/ambiente-nfe.ts';
import { emissaoHabilitada, leCorpo, vereditoConteudo, vereditoEstado, type DocumentoParaEnvio, type Veredito } from './regras.ts';

export interface DepsEmitir {
  sql: postgres.Sql | null;
  notaas: ConfigNotaas | null;
  /** Valor CRU de NFE_EMISSAO_HABILITADA, lido a cada pedido (ver emissaoHabilitada). */
  flagEmissao: () => string | undefined;
  /** Valor CRU de NFE_PRODUCAO_AUTORIZADA, lido a cada pedido. Ausente = só homologação. */
  flagProducao?: () => string | undefined;
  /** Org API da Notaas (opcional): confere o ambiente do projeto antes de enviar. */
  notaasOrg?: ConfigNotaasOrg | null;
  log?: (linha: string) => void;
}

type AmbienteNotaas = 'conferido' | 'nao_configurado';

type Ignorada = Extract<Veredito, { acao: 'ignorar' }>;

const USUARIO_AUDITORIA = { user_name: 'Edge nfe-emitir', user_agent: 'supabase-edge/nfe-emitir' };

export function criaHandlerEmitir(deps: DepsEmitir) {
  const log = deps.log ?? ((linha: string) => console.log(linha));
  const segredos = deps.notaas ? [deps.notaas.apiKey] : [];

  const recusada = (httpStatus: number, mensagem: string) =>
    json({ tipo: 'recusada', httpStatus, mensagem, retryAfterSegundos: null }, httpStatus);
  const ignorada = (v: Pick<Ignorada, 'motivo' | 'mensagem'> | { motivo: string; mensagem: string }, httpStatus = 409) =>
    json({ tipo: 'ignorada', motivo: v.motivo, mensagem: v.mensagem }, httpStatus);

  return async function handler(req: Request): Promise<Response> {
    const inicio = Date.now();
    const barrada = exigeChamadaInterna(req);
    if (barrada) return recusada(barrada.status, 'Chamada interna recusada.');
    // Segunda trava (E6A): sem NFE_EMISSAO_HABILITADA === "true" aqui, o pedido
    // para ANTES de ler o corpo, tocar no banco ou chamar a Notaas. Nada é
    // gravado; o Next trata a recusa como certeza de não envio.
    if (!emissaoHabilitada(deps.flagEmissao())) {
      log('[nfe-emitir] recusado=INTEGRACAO_DESATIVADA');
      return recusada(503, 'Emissão de NF-e desativada na função fiscal (INTEGRACAO_DESATIVADA).');
    }
    const sql = deps.sql;
    if (!sql) return recusada(503, 'Banco não configurado na função.');

    let corpo: unknown;
    try {
      corpo = await req.json();
    } catch {
      return recusada(400, 'Corpo inválido: envie somente { documentoId }.');
    }
    const documentoId = leCorpo(corpo);
    if (!documentoId) return recusada(400, 'Corpo inválido: envie somente { documentoId }.');

    const [doc] = await sql<(DocumentoParaEnvio & { tentativa: number; solicitado_por: string | null })[]>`
      select id, origem_tipo, ambiente, status, payload_envio, payload_hash, envio_iniciado_em,
             envio_processando_em, envio_incerto, invoice_id, tentativa, solicitado_por
        from nfe_documentos where id = ${documentoId}`;
    if (!doc) return ignorada({ motivo: 'nao_encontrado', mensagem: 'Documento não encontrado.' }, 404);

    const estado = vereditoEstado(doc);
    if (estado && estado.acao === 'ignorar') {
      log(`[nfe-emitir] documento=${doc.id} ignorado=${estado.motivo}`);
      return ignorada(estado);
    }

    const [config] = await sql<{ ambiente: string }[]>`select ambiente from fiscal_configuracoes where ativo = true limit 1`;
    const [{ divergente }] = await sql<{ divergente: boolean }[]>`
      select exists (select 1 from nfe_documentos where ${sql.unsafe(SQL_DOCUMENTO_COM_AMBIENTE_DIVERGENTE)}) as divergente`;
    const payloadValido = doc.payload_envio !== null && typeof doc.payload_envio === 'object' && !Array.isArray(doc.payload_envio);
    const corpoJson = payloadValido ? jsonCanonico(doc.payload_envio) : null;
    const hash = corpoJson ? await sha256Hex(corpoJson) : null;

    // Certeza de que nada foi enviado: documento vai para error (reenvio explícito liberado).
    const recusaComoErro = async (codigo: string, mensagem: string) => {
      const gravou = await registra(sql, doc, {
        set: { status: 'error', envio_incerto: false, motivo: mensagem },
        detalhes: { origem: 'edge', codigo, mensagem },
        evento: 'NFE_ERRO',
        marcador: null,
      });
      log(`[nfe-emitir] documento=${doc.id} recusado=${codigo}`);
      if (!gravou) return ignorada({ motivo: 'ja_processado', mensagem: 'Documento mudou de estado durante a validação.' });
      return json({ tipo: 'rejeitada', httpStatus: 422, codigo, mensagem, campos: [] });
    };

    const conteudo = vereditoConteudo(doc, config ?? null, hash, deps.notaas !== null, {
      producaoLiberada: producaoAutorizada(deps.flagProducao?.()),
      divergenciaPendente: divergente,
    });
    if (conteudo.acao === 'falhar') return recusaComoErro(conteudo.codigo, conteudo.mensagem);

    // Conferência do ambiente do projeto na Notaas (opcional: só com o token
    // de organização). Configurada, é obrigatória: sem resposta segura, nada
    // é enviado.
    let ambienteNotaas: AmbienteNotaas = 'nao_configurado';
    if (deps.notaasOrg) {
      const amb = await consultarAmbienteNotaas(deps.notaasOrg);
      if (amb.tipo === 'falha') {
        return recusaComoErro('EDGE_AMBIENTE_NAO_CONFERIDO', `Não foi possível conferir o ambiente do projeto na Notaas (${amb.mensagem}); nada foi enviado.`);
      }
      if (amb.tpAmb !== tpAmbEsperado(doc.ambiente)) {
        return recusaComoErro(
          'EDGE_AMBIENTE_NOTAAS_DIVERGENTE',
          `O projeto na Notaas está em ${amb.tpAmb === 1 ? 'PRODUÇÃO' : 'homologação'}, mas o documento é de ${rotuloAmbiente(doc.ambiente)}; nada foi enviado. Ajuste o ambiente na Notaas ou na configuração fiscal.`,
        );
      }
      ambienteNotaas = 'conferido';
    }

    // Aquisição do processamento: só UM pedido passa daqui por documento. As
    // condições de envio são repetidas no WHERE (estado, reivindicação, hash,
    // ambiente = o da config ativa, nenhuma divergência de ambiente pendente)
    // para valerem no instante da aquisição.
    const [adquirido] = await sql<{ marcador: string }[]>`
      update nfe_documentos set envio_processando_em = now(), updated_at = now()
       where id = ${doc.id}
         and status = 'submitting' and invoice_id is null
         and envio_iniciado_em is not null
         and envio_processando_em is null and envio_incerto = false
         and origem_tipo = 'venda' and ambiente = ${doc.ambiente}
         and payload_envio is not null and payload_hash = ${hash}
         and exists (select 1 from fiscal_configuracoes where ativo = true and ambiente = ${doc.ambiente})
         and not exists (select 1 from nfe_documentos where ${sql.unsafe(SQL_DOCUMENTO_COM_AMBIENTE_DIVERGENTE)})
      returning envio_processando_em::text as marcador`; // texto: um Date do JS perderia os microssegundos
    if (!adquirido) {
      const [atual] = await sql<DocumentoParaEnvio[]>`
        select id, origem_tipo, ambiente, status, payload_envio, payload_hash, envio_iniciado_em,
               envio_processando_em, envio_incerto, invoice_id
          from nfe_documentos where id = ${doc.id}`;
      const v = atual ? vereditoEstado(atual) : null;
      const perdeu = v && v.acao === 'ignorar'
        ? v
        : { motivo: 'ja_processado', mensagem: 'Documento mudou de estado antes do envio.' };
      log(`[nfe-emitir] documento=${doc.id} ignorado=${perdeu.motivo}`);
      return ignorada(perdeu);
    }

    const r = await emitirNaNotaas(deps.notaas!, corpoJson!);
    const resposta = await persisteResultado(sql, { ...doc, ambienteNotaas }, adquirido.marcador, r, segredos, log);
    log(`[nfe-emitir] documento=${doc.id} resultado=${resposta.tipo} http=${r.httpStatus ?? '-'} ms=${Date.now() - inicio}`);
    return json(resposta);
  };
}

// ── Persistência ─────────────────────────────────────────────────────────────

interface Mudanca {
  set: { status?: string; envio_incerto?: boolean; motivo?: string; invoice_id?: string; retorno_api?: unknown; tp_amb?: 1 | 2 };
  detalhes: Record<string, unknown> | null;
  evento: string;
  /**
   * Valor de envio_processando_em adquirido por ESTE pedido: a escrita só
   * vale para o documento ainda travado por ele. null: antes da aquisição
   * (exige documento sem marcador).
   */
  marcador: string | null;
  auditoriaExtra?: Record<string, unknown>;
}

/**
 * UPDATE condicional + auditoria na mesma transação. Sempre libera o
 * marcador de processamento (o resultado registrado é o que o encerra).
 * Retorna false se o documento não estava mais no estado esperado. Tenta de novo em falha
 * transitória de banco (nunca em violação de constraint) — repetir a ESCRITA
 * é seguro; o que nunca se repete é a chamada à Notaas.
 */
async function registra(sql: postgres.Sql, doc: { id: string; tentativa: number; solicitado_por: string | null }, m: Mudanca): Promise<boolean> {
  const s = m.set;
  for (let tentativa = 1; ; tentativa++) {
    try {
      return await sql.begin(async (tx) => {
        const linhas = await tx`
          update nfe_documentos set
            status = coalesce(${s.status ?? null}, status),
            envio_incerto = coalesce(${s.envio_incerto ?? null}::boolean, envio_incerto),
            motivo = coalesce(${s.motivo ?? null}, motivo),
            invoice_id = coalesce(${s.invoice_id ?? null}, invoice_id),
            tp_amb = coalesce(${s.tp_amb ?? null}::int, tp_amb),
            retorno_api = coalesce(${s.retorno_api ? tx.json(s.retorno_api as postgres.JSONValue) : null}::jsonb, retorno_api),
            erro_detalhes = coalesce(${m.detalhes ? tx.json(m.detalhes as postgres.JSONValue) : null}::jsonb, erro_detalhes),
            envio_processando_em = null,
            updated_at = now()
           where id = ${doc.id} and status = 'submitting' and invoice_id is null
             and envio_incerto = false
             and envio_processando_em is not distinct from ${m.marcador}::text::timestamptz
          returning status, invoice_id, envio_incerto`;
        if (linhas.length === 0) return false;
        const depois = linhas[0];
        await tx`
          insert into audit_logs (tabela, registro_id, acao, dados_antigos, dados_novos, user_id, user_name, user_agent)
          values ('nfe_documentos', ${doc.id}, 'UPDATE', ${tx.json({ status: 'submitting' })},
                  ${tx.json({
                    evento: m.evento,
                    status: depois.status,
                    invoice_id: depois.invoice_id,
                    envio_incerto: depois.envio_incerto,
                    tentativa: doc.tentativa,
                    ...m.auditoriaExtra,
                  } as postgres.JSONValue)},
                  ${doc.solicitado_por}, ${USUARIO_AUDITORIA.user_name}, ${USUARIO_AUDITORIA.user_agent})`;
        return true;
      });
    } catch (err) {
      const codigo = (err as { code?: string })?.code ?? '';
      if (codigo.startsWith('23') || tentativa >= 3) throw err;
      await new Promise((r) => setTimeout(r, 150 * tentativa));
    }
  }
}

async function persisteResultado(
  sql: postgres.Sql,
  doc: { id: string; tentativa: number; solicitado_por: string | null; ambiente: string; ambienteNotaas: AmbienteNotaas },
  marcador: string,
  r: ResultadoEmissaoNotaas,
  segredos: string[],
  log: (linha: string) => void,
): Promise<Record<string, unknown>> {
  switch (r.tipo) {
    case 'aceita': {
      // tpAmb diferente do ambiente do documento é alerta. O 202 costuma vir
      // sem tpAmb: isso é "não informado" (a consulta de status confirma
      // depois), nunca alerta.
      const alerta = ambienteDiverge(doc.ambiente, r.tpAmb);
      if (alerta) log(`[nfe-emitir] ALERTA documento=${doc.id} tpAmb=${r.tpAmb} (esperado ${tpAmbEsperado(doc.ambiente)})`);
      const retorno = { tipo: 'aceita', status: r.status, tpAmb: r.tpAmb, criadaEm: r.criadaEm, httpStatus: r.httpStatus, alertaAmbiente: alerta };
      try {
        const gravou = await registra(sql, doc, {
          set: { invoice_id: r.invoiceId, status: 'queued', envio_incerto: false, retorno_api: retorno, ...(r.tpAmb !== null ? { tp_amb: r.tpAmb } : {}) },
          detalhes: null,
          evento: alerta ? (r.tpAmb === 1 ? 'NFE_ALERTA_AMBIENTE_PRODUCAO' : 'NFE_ALERTA_AMBIENTE_HOMOLOGACAO') : 'NFE_ENVIO_ACEITO',
          marcador,
          auditoriaExtra: { tp_amb: r.tpAmb, http_status: r.httpStatus, ambiente: doc.ambiente, ambiente_notaas: doc.ambienteNotaas },
        });
        if (!gravou) {
          // A Notaas criou a nota, mas o documento já não esperava por ela
          // (ex.: foi conciliado como inexistente). O invoiceId fica registrado
          // para conciliação; nada é sobrescrito.
          log(`[nfe-emitir] ALERTA documento=${doc.id} estado mudou antes de gravar o invoiceId`);
          await sql`
            insert into audit_logs (tabela, registro_id, acao, dados_novos, user_id, user_name, user_agent)
            values ('nfe_documentos', ${doc.id}, 'UPDATE',
                    ${sql.json({ evento: 'NFE_CONCILIACAO_NECESSARIA', motivo: 'invoice_sem_documento_aguardando', invoice_id: limpaTexto(r.invoiceId, segredos, 200), tentativa: doc.tentativa })},
                    ${doc.solicitado_por}, ${USUARIO_AUDITORIA.user_name}, ${USUARIO_AUDITORIA.user_agent})`;
        }
      } catch (err) {
        if ((err as { code?: string })?.code === '23505') {
          // invoiceId já pertence a outro documento: não dá para gravar sem
          // mentir. Fica incerto, com a referência guardada para conciliação.
          log(`[nfe-emitir] ALERTA documento=${doc.id} invoiceId repetido pela Notaas`);
          await registra(sql, doc, {
            set: { envio_incerto: true },
            detalhes: { origem: 'edge', tipo: 'incerta', motivo: 'invoice_repetido', invoiceId: limpaTexto(r.invoiceId, segredos, 200) },
            evento: 'NFE_ENVIO_INCERTO',
            marcador,
          });
          return { tipo: 'incerta', motivo: 'resposta_inesperada', httpStatus: r.httpStatus, mensagem: 'A Notaas devolveu um invoiceId que já pertence a outro documento.' };
        }
        // Banco indisponível depois de 3 tentativas: o invoiceId vai na resposta
        // para o Next gravar (caminho de reserva, que também libera o marcador)
        // e fica no log para conciliação.
        log(`[nfe-emitir] FALHA ao gravar invoiceId documento=${doc.id} invoiceId=${limpaTexto(r.invoiceId, segredos, 200)}`);
      }
      return { tipo: 'aceita', invoiceId: r.invoiceId, status: 'queued', tpAmb: r.tpAmb, criadaEm: r.criadaEm };
    }
    case 'rejeitada':
    case 'recusada': {
      const detalhes = r.tipo === 'rejeitada'
        ? { origem: 'notaas', tipo: r.tipo, httpStatus: r.httpStatus, codigo: r.codigo, mensagem: r.mensagem, campos: r.campos }
        : { origem: 'notaas', tipo: r.tipo, httpStatus: r.httpStatus, mensagem: r.mensagem, retryAfterSegundos: r.retryAfterSegundos };
      await registra(sql, doc, {
        set: { status: 'error', envio_incerto: false, motivo: r.mensagem },
        detalhes,
        evento: 'NFE_ERRO',
        marcador,
        auditoriaExtra: { http_status: r.httpStatus, detalhe: limpaTexto(r.mensagem, segredos, 200) },
      });
      return r.tipo === 'rejeitada'
        ? { tipo: 'rejeitada', httpStatus: r.httpStatus, codigo: r.codigo, mensagem: r.mensagem, campos: r.campos }
        : { tipo: 'recusada', httpStatus: r.httpStatus, mensagem: r.mensagem, retryAfterSegundos: r.retryAfterSegundos };
    }
    case 'incerta': {
      await registra(sql, doc, {
        set: { envio_incerto: true },
        detalhes: { origem: 'notaas', tipo: 'incerta', motivo: r.motivo, httpStatus: r.httpStatus, mensagem: r.mensagem },
        evento: 'NFE_ENVIO_INCERTO',
        marcador,
        auditoriaExtra: { http_status: r.httpStatus, motivo: r.motivo },
      });
      return { tipo: 'incerta', motivo: r.motivo, httpStatus: r.httpStatus, mensagem: r.mensagem };
    }
  }
}
