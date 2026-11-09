// Aplica um informe da Notaas (status, webhook, conciliação) a um documento,
// DENTRO da transação de quem chama. Nunca faz HTTP: a chamada à Notaas
// acontece antes, fora da transação.
//
// Ordem: trava a linha (FOR UPDATE) → confere que a chave de acesso não é de
// outro documento → planeja (_shared/nfe-estado.ts) → grava → audita →
// valida a configuração fiscal se houve autorização comprovada. Tudo ou nada.

import type postgres from 'npm:postgres@3.4.9';
import { planejaInforme, type InformeNotaas, type PlanoInforme, type StatusNfe } from './nfe-estado.ts';

type Tx = postgres.TransactionSql | postgres.Sql;

export interface AtorEdge {
  user_id: string | null;
  user_name: string;
  user_agent: string;
}

export interface OpcoesInforme {
  /** Grava status_consultado_em = now() (consulta de status e conciliação). */
  marcaConsulta?: boolean;
  /** Conciliação: grava este invoiceId (documento ainda sem invoiceId). */
  vinculaInvoiceId?: string;
  /** Evento de auditoria no lugar do que o plano sugerir (ex.: conciliação). */
  eventoForcado?: string;
  /** Metadados extras na auditoria (sem payload, sem segredo). */
  auditoriaExtra?: Record<string, unknown>;
}

export type ResultadoAplicacao =
  | { tipo: 'sem_documento' }
  | { tipo: 'conflito'; motivo: 'chave_de_outro_documento' | 'invoice_de_outro_documento' | 'estado_mudou'; statusAtual: string | null }
  | {
    tipo: 'aplicado';
    decisao: PlanoInforme['decisao'];
    statusAntes: StatusNfe;
    statusDepois: StatusNfe;
    alterado: boolean;
    configuracaoValidada: boolean;
    avisos: PlanoInforme['avisos'];
    divergencias: string[];
  };

interface LinhaDoc {
  id: string;
  status: StatusNfe;
  ambiente: string;
  invoiceId: string | null;
  tentativa: number;
  envioIncerto: boolean;
  envioProcessandoEm: Date | null;
  numero: number | null;
  serie: number | null;
  chaveAcesso: string | null;
  protocolo: string | null;
  codigoStatus: number | null;
  motivo: string | null;
  tpAmb: number | null;
  emitidaEm: Date | null;
  valorTotal: string | null;
  valorProdutos: string | null;
  valorTributos: string | null;
  retornoApi: { tpAmb?: unknown } | null;
}

export async function aplicaInforme(
  tx: Tx,
  documentoId: string,
  inf: InformeNotaas,
  ator: AtorEdge,
  op: OpcoesInforme = {},
): Promise<ResultadoAplicacao> {
  const [doc] = await tx<LinhaDoc[]>`
    select id, status, ambiente, invoice_id as "invoiceId", tentativa, envio_incerto as "envioIncerto",
           envio_processando_em as "envioProcessandoEm", numero, serie, chave_acesso as "chaveAcesso",
           protocolo, codigo_status as "codigoStatus", motivo, tp_amb as "tpAmb", emitida_em as "emitidaEm",
           valor_total as "valorTotal", valor_produtos as "valorProdutos", valor_tributos as "valorTributos",
           retorno_api as "retornoApi"
      from nfe_documentos where id = ${documentoId} for update`;
  if (!doc) return { tipo: 'sem_documento' };

  if (op.vinculaInvoiceId) {
    // Conciliação: o documento tem de continuar sem invoiceId, e o id não pode
    // ser de outra tentativa.
    if (doc.invoiceId !== null || doc.status !== 'submitting') return { tipo: 'conflito', motivo: 'estado_mudou', statusAtual: doc.status };
    const [outro] = await tx`select 1 from nfe_documentos where invoice_id = ${op.vinculaInvoiceId} and id <> ${doc.id}`;
    if (outro) return { tipo: 'conflito', motivo: 'invoice_de_outro_documento', statusAtual: doc.status };
  }

  if (inf.chaveAcesso) {
    const [outro] = await tx`select 1 from nfe_documentos where chave_acesso = ${inf.chaveAcesso} and id <> ${doc.id}`;
    if (outro) return { tipo: 'conflito', motivo: 'chave_de_outro_documento', statusAtual: doc.status };
  }

  const tpAmbConhecido = doc.retornoApi?.tpAmb === 1 || doc.retornoApi?.tpAmb === 2 ? doc.retornoApi.tpAmb : null;
  const plano = planejaInforme({ ...doc, tpAmbConhecido }, inf);
  if (plano.decisao === 'recusar') {
    return { tipo: 'aplicado', decisao: 'recusar', statusAntes: doc.status, statusDepois: doc.status, alterado: false, configuracaoValidada: false, avisos: plano.avisos, divergencias: [] };
  }

  const m = plano.mudanca;
  const temMudanca = Object.keys(m).length > 0 || !!op.vinculaInvoiceId;
  if (temMudanca || op.marcaConsulta) {
    await tx`
      update nfe_documentos set
        status = coalesce(${m.status ?? null}, status),
        invoice_id = coalesce(${op.vinculaInvoiceId ?? null}, invoice_id),
        numero = coalesce(${m.numero ?? null}::int, numero),
        serie = coalesce(${m.serie ?? null}::int, serie),
        chave_acesso = coalesce(${m.chaveAcesso ?? null}, chave_acesso),
        protocolo = coalesce(${m.protocolo ?? null}, protocolo),
        codigo_status = coalesce(${m.codigoStatus ?? null}::int, codigo_status),
        motivo = coalesce(${m.motivo ?? null}, motivo),
        tp_amb = coalesce(${m.tpAmb ?? null}::int, tp_amb),
        emitida_em = coalesce(${m.emitidaEm ?? null}::text::timestamptz, emitida_em),
        valor_total = coalesce(${m.valorTotal ?? null}::numeric, valor_total),
        valor_produtos = coalesce(${m.valorProdutos ?? null}::numeric, valor_produtos),
        valor_tributos = coalesce(${m.valorTributos ?? null}::numeric, valor_tributos),
        erro_detalhes = coalesce(${m.erroDetalhes ? tx.json(m.erroDetalhes as postgres.JSONValue) : null}::jsonb, erro_detalhes),
        envio_incerto = case when ${m.envioIncerto === false}::boolean then false else envio_incerto end,
        envio_processando_em = case when ${m.liberaProcessamento === true}::boolean then null else envio_processando_em end,
        status_consultado_em = case when ${!!op.marcaConsulta}::boolean then now() else status_consultado_em end,
        updated_at = now()
      where id = ${doc.id}`;
  }

  const evento = op.eventoForcado ?? plano.evento;
  if (evento && (temMudanca || op.eventoForcado)) {
    await tx`
      insert into audit_logs (tabela, registro_id, acao, dados_antigos, dados_novos, user_id, user_name, user_agent)
      values ('nfe_documentos', ${doc.id}, 'UPDATE',
              ${tx.json({ status: doc.status, invoice_id: doc.invoiceId })},
              ${tx.json({
                evento,
                origem: inf.origem,
                status: plano.statusFinal,
                invoice_id: op.vinculaInvoiceId ?? doc.invoiceId,
                codigo_status: m.codigoStatus ?? doc.codigoStatus,
                tentativa: doc.tentativa,
                ...(m.tpAmb ? { tp_amb: m.tpAmb } : {}),
                ...(plano.alertaAmbiente ? { alerta_ambiente: true, tp_amb: inf.tpAmb } : {}),
                ...(plano.divergencias.length ? { divergencias: plano.divergencias } : {}),
                ...op.auditoriaExtra,
              } as postgres.JSONValue)},
              ${ator.user_id}, ${ator.user_name}, ${ator.user_agent})`;
  }

  let configuracaoValidada = false;
  if (plano.autorizacaoConfirmada) {
    // Primeira NF-e autorizada no ambiente da configuração ativa: o emitente
    // está comprovadamente certo NESTE ambiente. Só vira uma vez (condição no
    // WHERE); trocar de ambiente zera a validação (gatilho da 0019).
    const [cfg] = await tx<{ id: string }[]>`
      update fiscal_configuracoes set configuracao_validada = true, validada_em = now(), updated_at = now()
       where ativo = true and ambiente = ${doc.ambiente} and configuracao_validada = false
      returning id`;
    if (cfg) {
      configuracaoValidada = true;
      await tx`
        insert into audit_logs (tabela, registro_id, acao, dados_antigos, dados_novos, user_id, user_name, user_agent)
        values ('fiscal_configuracoes', ${cfg.id}, 'UPDATE', ${tx.json({ configuracao_validada: false })},
                ${tx.json({ evento: 'NFE_CONFIGURACAO_VALIDADA', configuracao_validada: true, ambiente: doc.ambiente, nfe_documento_id: doc.id, origem: inf.origem })},
                ${ator.user_id}, ${ator.user_name}, ${ator.user_agent})`;
    }
  }

  return {
    tipo: 'aplicado',
    decisao: plano.decisao,
    statusAntes: doc.status,
    statusDepois: plano.statusFinal,
    alterado: plano.statusFinal !== doc.status,
    configuracaoValidada,
    avisos: plano.avisos,
    divergencias: plano.divergencias,
  };
}
