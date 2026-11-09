// Cancelamento de NF-e (Etapa 7) — o que a action cancelarNfe executa.
//
// Antes de pedir qualquer coisa à Edge nfe-cancelar:
//   - trava NFE_CANCELAMENTO_AUTORIZADO=true no Worker (ausente = bloqueado);
//   - nota de produção: também a trava NFE_PRODUCAO_AUTORIZADA (Worker aqui;
//     a das Edges, na nfe-cancelar);
//   - integração com as Edges ligada;
//   - motivo de 15 a 255 caracteres;
//   - confirmação dupla: a pessoa digita o NÚMERO da NF-e que está cancelando
//     (o servidor confere com o documento — não basta o navegador);
//   - as mesmas regras da Edge (_shared/nfe-cancelamento.ts): ambiente,
//     autorizada, prazo legal de 24 h, sem pedido em andamento.
// A Edge confere tudo de novo com a linha travada, grava o pedido e audita.
// O cancelamento só vale quando a SEFAZ confirmar (consulta de status ou
// webhook nfe.cancelled); até lá a nota segue autorizada.

import { eq } from 'drizzle-orm';
import { nfeDocumentos } from '@/db/schema/fiscal';
import { normalizaMotivoCancelamento, recusaCancelamento, MOTIVO_MIN, MOTIVO_MAX } from '@/supabase/functions/_shared/nfe-cancelamento';
import { cancelarPeloGateway, CANCELAMENTO_DESABILITADO } from './nfe-gateway';
import { resumo, sanitizaTexto, type ContextoNfe, type ResultadoNfe, type ResumoDocumentoNfe } from './nfe-servico';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ResultadoCancelamentoNfe {
  /** SOLICITADO: a Notaas aceitou; falta a confirmação da SEFAZ. */
  resultado: 'SOLICITADO';
  documento: ResumoDocumentoNfe;
}

const erro = <T>(codigo: Extract<ResultadoNfe<T>, { success: false }>['codigo'], error: string): ResultadoNfe<T> =>
  ({ success: false, codigo, error });

export async function cancelarNfeServico(
  ctx: ContextoNfe,
  documentoId: string,
  motivo: string,
  confirmacaoNumero: string,
  agora = Date.now(),
): Promise<ResultadoNfe<ResultadoCancelamentoNfe>> {
  if (!UUID.test(documentoId ?? '')) return erro('PARAMETRO_INVALIDO', 'Documento inválido.');
  // Trava antes de qualquer leitura fiscal.
  if (ctx.cancelamentoAutorizado !== true) return erro('CANCELAMENTO_NAO_AUTORIZADO', CANCELAMENTO_DESABILITADO);
  const motivoLimpo = normalizaMotivoCancelamento(motivo);
  if (!motivoLimpo) return erro('MOTIVO_OBRIGATORIO', `Informe o motivo do cancelamento (${MOTIVO_MIN} a ${MOTIVO_MAX} caracteres).`);

  const [doc] = await ctx.db.select().from(nfeDocumentos).where(eq(nfeDocumentos.id, documentoId));
  if (!doc) return erro('DOCUMENTO_NAO_ENCONTRADO', 'Documento fiscal não encontrado.');
  const recusa = recusaCancelamento(doc, agora, ctx.producaoAutorizada === true);
  if (recusa) return erro('ESTADO_NAO_PERMITE', recusa.mensagem);
  if (doc.numero === null || String(confirmacaoNumero ?? '').trim() !== String(doc.numero)) {
    return erro('CONFIRMACAO_INVALIDA', 'Confirmação não confere: digite o número desta NF-e para confirmar o cancelamento.');
  }
  if (ctx.gateway.modo === 'desativado') return erro('INTEGRACAO_DESATIVADA', 'A integração com a Notaas ainda não está habilitada neste ambiente.');

  const r = await cancelarPeloGateway(ctx.gateway, { documentoId: doc.id, motivo: motivoLimpo, usuarioId: ctx.ator.userId });
  if (r.tipo === 'recusado') {
    const mensagem = sanitizaTexto(r.mensagem, 300) ?? 'Cancelamento recusado.';
    return erro(r.motivo === 'notaas' ? 'CANCELAMENTO_RECUSADO' : 'ESTADO_NAO_PERMITE', mensagem);
  }
  if (r.tipo === 'incerto') {
    return erro('CANCELAMENTO_INCERTO', 'Não foi possível confirmar se o pedido chegou à Notaas. Use "Consultar status" antes de pedir de novo.');
  }
  const [atual] = await ctx.db.select().from(nfeDocumentos).where(eq(nfeDocumentos.id, doc.id));
  return { success: true, data: { resultado: 'SOLICITADO', documento: resumo(atual) } };
}
