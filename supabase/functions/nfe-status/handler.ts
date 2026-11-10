// Edge Function nfe-status — lógica (o index.ts só liga no Deno.serve).
//
// Entrada: { documentoId } e mais nada. O invoiceId consultado é SEMPRE o
// gravado no documento; nunca vem do chamador.
//
//   - sem invoiceId: não chama a Notaas. Devolve a situação derivada
//     (em processamento, conciliação necessária, erro confirmado...);
//   - com invoiceId: GET /nfe/invoices/{id}/status FORA de transação; depois,
//     numa transação curta, trava o documento, reaplica a regra de
//     _shared/nfe-estado.ts sobre o estado ATUAL (um webhook pode ter chegado
//     no meio) e grava + audita. Resposta antiga nunca sobrescreve estado novo.
//
// Nunca emite nem reenvia. Logs só com documentoId, resultado e HTTP.

import type postgres from 'npm:postgres@3.4.9';
import { exigeChamadaInterna, json } from '../_shared/fiscal.ts';
import { consultarStatusNaNotaas, informeDoStatus, type ConfigNotaas } from '../_shared/notaas.ts';
import { situacaoDocumento } from '../_shared/nfe-estado.ts';
import { ambienteDiverge, ehAmbienteNfe, tpAmbEsperado } from '../_shared/ambiente-nfe.ts';
import { aplicaInforme, type AtorEdge } from '../_shared/persistencia-nfe.ts';
import { pedeEmailAutomatico } from '../_shared/email-automatico.ts';
import { leCorpo } from '../nfe-emitir/regras.ts';

export interface DepsStatus {
  sql: postgres.Sql | null;
  notaas: ConfigNotaas | null;
  log?: (linha: string) => void;
  /** Etapa 8.4: chamado DEPOIS de gravar quando a nota fica autorizada/cancelada (envio automático do e-mail). */
  aoAutorizarOuCancelar?: (documentoId: string) => void;
}

const ATOR: AtorEdge = { user_id: null, user_name: 'Edge nfe-status', user_agent: 'supabase-edge/nfe-status' };

export function criaHandlerStatus(deps: DepsStatus) {
  const log = deps.log ?? ((linha: string) => console.log(linha));
  const falha = (httpStatus: number, motivo: string, mensagem: string, extra: Record<string, unknown> = {}) =>
    json({ tipo: 'falha', motivo, mensagem, ...extra }, httpStatus);

  return async function handler(req: Request): Promise<Response> {
    const inicio = Date.now();
    const barrada = exigeChamadaInterna(req);
    if (barrada) return falha(barrada.status, 'recusada', 'Chamada interna recusada.');
    const sql = deps.sql;
    if (!sql) return falha(503, 'recusada', 'Banco não configurado na função.');

    let corpo: unknown;
    try {
      corpo = await req.json();
    } catch {
      return falha(400, 'recusada', 'Corpo inválido: envie somente { documentoId }.');
    }
    const documentoId = leCorpo(corpo);
    if (!documentoId) return falha(400, 'recusada', 'Corpo inválido: envie somente { documentoId }.');

    const [doc] = await sql<{
      id: string; status: string; ambiente: string; invoiceId: string | null;
      envioIniciadoEm: Date | null; envioProcessandoEm: Date | null; envioIncerto: boolean;
    }[]>`
      select id, status, ambiente, invoice_id as "invoiceId", envio_iniciado_em as "envioIniciadoEm",
             envio_processando_em as "envioProcessandoEm", envio_incerto as "envioIncerto"
        from nfe_documentos where id = ${documentoId}`;
    if (!doc) return falha(404, 'recusada', 'Documento não encontrado.');
    // Consultar vale para os dois ambientes: a nota existe, e o estado real
    // dela é sempre registrado (produção sem trava também — só ler).
    if (!ehAmbienteNfe(doc.ambiente)) return falha(422, 'recusada', 'Documento com ambiente desconhecido.');

    if (!doc.invoiceId) {
      const situacao = situacaoDocumento(doc);
      log(`[nfe-status] documento=${doc.id} sem_invoice situacao=${situacao}`);
      return json({ tipo: 'sem_invoice', situacao });
    }
    if (!deps.notaas) return falha(503, 'recusada', 'Integração com a Notaas não configurada no servidor.');

    const r = await consultarStatusNaNotaas(deps.notaas, doc.invoiceId);
    if (r.tipo === 'nao_encontrada') {
      // invoiceId gravado que a Notaas não conhece: projeto/API key trocados?
      log(`[nfe-status] ALERTA documento=${doc.id} invoice nao encontrado na Notaas`);
      return json({ tipo: 'nao_encontrada' });
    }
    if (r.tipo === 'falha') {
      log(`[nfe-status] documento=${doc.id} resultado=falha motivo=${r.motivo} http=${r.httpStatus ?? '-'} ms=${Date.now() - inicio}`);
      return json({ tipo: 'falha', motivo: r.motivo, mensagem: r.mensagem, retryAfterSegundos: r.retryAfterSegundos });
    }

    const informe = informeDoStatus(r);
    const aplicacao = await sql.begin((tx) => aplicaInforme(tx, doc.id, { origem: 'status', ...informe }, ATOR, { marcaConsulta: true }));
    if (aplicacao.tipo !== 'aplicado') {
      log(`[nfe-status] ALERTA documento=${doc.id} conflito=${aplicacao.tipo === 'conflito' ? aplicacao.motivo : aplicacao.tipo}`);
      return json({ tipo: 'falha', motivo: 'resposta_inesperada', mensagem: 'A Notaas informou dados que conflitam com outro documento; nada foi gravado.', conflito: true });
    }
    if (pedeEmailAutomatico(aplicacao.alterado, aplicacao.statusDepois)) deps.aoAutorizarOuCancelar?.(doc.id);
    if (ambienteDiverge(doc.ambiente, informe.tpAmb)) {
      log(`[nfe-status] ALERTA documento=${doc.id} tpAmb=${informe.tpAmb} (esperado ${tpAmbEsperado(doc.ambiente)})`);
    }
    log(`[nfe-status] documento=${doc.id} resultado=ok status=${informe.status} decisao=${aplicacao.decisao} final=${aplicacao.statusDepois} ms=${Date.now() - inicio}`);
    return json({
      tipo: 'ok',
      ...informe,
      aplicacao: { decisao: aplicacao.decisao, statusFinal: aplicacao.statusDepois, alterado: aplicacao.alterado, configuracaoValidada: aplicacao.configuracaoValidada },
    });
  };
}
