// Edge Function nfe-cancelar — lógica (o index.ts só liga no Deno.serve).
//
// Entrada (x-fiscal-secret): { documentoId, motivo, usuarioId } e mais nada.
// O invoiceId vem SEMPRE do documento gravado.
//
// Fluxo (regras em _shared/nfe-cancelamento.ts, as mesmas do Next):
//   1. trava a linha e confere: ambiente (produção só com a trava
//      NFE_PRODUCAO_AUTORIZADA), autorizada, com invoiceId e chave,
//      dentro do prazo legal de 24 h, sem pedido em andamento; grava o pedido
//      (motivo, quando, quem) + auditoria NFE_CANCELAMENTO_SOLICITADO;
//   2. POST /nfe/cancelar na Notaas (uma vez; nunca repete sozinha);
//   3. resultado:
//        aceito    auditoria NFE_CANCELAMENTO_ACEITO; a nota segue autorizada
//                  até a SEFAZ confirmar (consulta de status ou webhook
//                  nfe.cancelled, que já fazem issued → cancelled);
//        recusado  limpa o pedido (nada foi pedido à SEFAZ) + auditoria
//                  NFE_CANCELAMENTO_RECUSADO;
//        incerto   mantém o pedido + auditoria NFE_CANCELAMENTO_INCERTO.
//
// Não emite, não reenvia. Logs sem motivo, sem segredos, sem dados do
// destinatário.

import type postgres from 'npm:postgres@3.4.9';
import { exigeChamadaInterna, json } from '../_shared/fiscal.ts';
import type { ConfigNotaas } from '../_shared/notaas.ts';
import { cancelarNaNotaas, lePedidoCancelamento, recusaCancelamento, type DocParaCancelamento } from '../_shared/nfe-cancelamento.ts';
import { producaoAutorizada } from '../_shared/ambiente-nfe.ts';

export interface DepsCancelar {
  sql: postgres.Sql | null;
  notaas: ConfigNotaas | null;
  /** Valor CRU de NFE_PRODUCAO_AUTORIZADA, lido a cada pedido. Ausente = só homologação. */
  flagProducao?: () => string | undefined;
  log?: (linha: string) => void;
  agora?: () => number;
}

type Doc = DocParaCancelamento & { id: string; invoiceId: string | null };

const ATOR = { user_name: 'Edge nfe-cancelar', user_agent: 'supabase-edge/nfe-cancelar' };

export function criaHandlerCancelar(deps: DepsCancelar) {
  const log = deps.log ?? ((linha: string) => console.log(linha));
  const agora = deps.agora ?? (() => Date.now());
  const recusa = (httpStatus: number, motivo: string, mensagem: string) => json({ tipo: 'recusado', motivo, mensagem }, httpStatus);

  async function audita(sql: postgres.Sql | postgres.TransactionSql, documentoId: string, usuarioId: string, dados: Record<string, unknown>) {
    await sql`
      insert into audit_logs (tabela, registro_id, acao, dados_novos, user_id, user_name, user_agent)
      values ('nfe_documentos', ${documentoId}, 'UPDATE', ${sql.json(dados as postgres.JSONValue)},
              ${usuarioId}, ${ATOR.user_name}, ${ATOR.user_agent})`;
  }

  return async function handler(req: Request): Promise<Response> {
    const inicio = Date.now();
    const barrada = exigeChamadaInterna(req);
    if (barrada) return recusa(barrada.status, 'chamada_recusada', 'Chamada interna recusada.');
    const sql = deps.sql;
    if (!sql || !deps.notaas) return recusa(503, 'nao_configurada', 'Função não configurada.');

    let corpo: unknown;
    try {
      corpo = await req.json();
    } catch {
      return recusa(400, 'corpo_invalido', 'Corpo inválido.');
    }
    const p = lePedidoCancelamento(corpo);
    if (!p) return recusa(400, 'corpo_invalido', 'Envie { documentoId, motivo (15 a 255 caracteres), usuarioId }.');

    // 1. Pedido gravado com a linha travada: dois cliques não viram dois pedidos.
    const reivindicado = await sql.begin(async (tx) => {
      const [doc] = await tx<Doc[]>`
        select id, status, ambiente, invoice_id as "invoiceId", chave_acesso as "chaveAcesso", emitida_em as "emitidaEm",
               cancelamento_solicitado_em as "cancelamentoSolicitadoEm"
          from nfe_documentos where id = ${p.documentoId} for update`;
      if (!doc) return { ok: false as const, http: 404, motivo: 'nao_encontrado', mensagem: 'Documento não encontrado.' };
      const r = recusaCancelamento(doc, agora(), producaoAutorizada(deps.flagProducao?.()));
      if (r) return { ok: false as const, http: r.codigo === 'ambiente' ? 422 : 409, motivo: r.codigo, mensagem: r.mensagem };
      await tx`
        update nfe_documentos
           set cancelamento_motivo = ${p.motivo}, cancelamento_solicitado_em = now(), cancelamento_solicitado_por = ${p.usuarioId}
         where id = ${doc.id}`;
      await audita(tx, doc.id, p.usuarioId, { evento: 'NFE_CANCELAMENTO_SOLICITADO', motivo: p.motivo });
      return { ok: true as const, invoiceId: doc.invoiceId! };
    });
    if (!reivindicado.ok) {
      log(`[nfe-cancelar] documento=${p.documentoId} resultado=recusado motivo=${reivindicado.motivo}`);
      return recusa(reivindicado.http, reivindicado.motivo, reivindicado.mensagem);
    }

    // 2. Uma chamada à Notaas.
    const r = await cancelarNaNotaas(deps.notaas, reivindicado.invoiceId, p.motivo);

    // 3. Resultado.
    if (r.tipo === 'aceito') {
      await audita(sql, p.documentoId, p.usuarioId, { evento: 'NFE_CANCELAMENTO_ACEITO', http: r.httpStatus });
      log(`[nfe-cancelar] documento=${p.documentoId} resultado=aceito http=${r.httpStatus} ms=${Date.now() - inicio}`);
      return json({ tipo: 'aceito' });
    }
    if (r.tipo === 'recusado') {
      await sql.begin(async (tx) => {
        // Só limpa se o pedido ainda é este (a nota segue autorizada).
        await tx`
          update nfe_documentos
             set cancelamento_motivo = null, cancelamento_solicitado_em = null, cancelamento_solicitado_por = null
           where id = ${p.documentoId} and status = 'issued' and cancelamento_solicitado_por = ${p.usuarioId}`;
        await audita(tx, p.documentoId, p.usuarioId, { evento: 'NFE_CANCELAMENTO_RECUSADO', http: r.httpStatus, codigo: r.codigo, mensagem: r.mensagem });
      });
      log(`[nfe-cancelar] documento=${p.documentoId} resultado=recusado_notaas http=${r.httpStatus} ms=${Date.now() - inicio}`);
      return json({ tipo: 'recusado', motivo: 'notaas', mensagem: r.mensagem, httpStatus: r.httpStatus, retryAfterSegundos: r.retryAfterSegundos });
    }
    await audita(sql, p.documentoId, p.usuarioId, { evento: 'NFE_CANCELAMENTO_INCERTO', motivo_tecnico: r.motivo, http: r.httpStatus });
    log(`[nfe-cancelar] ALERTA documento=${p.documentoId} resultado=incerto motivo=${r.motivo} http=${r.httpStatus ?? '-'} ms=${Date.now() - inicio}`);
    return json({ tipo: 'incerto', mensagem: 'Não foi possível confirmar se a Notaas recebeu o pedido. Use "Consultar status" antes de pedir de novo.' });
  };
}
