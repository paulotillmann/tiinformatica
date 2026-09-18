import { baseRequest } from './client';
import type {
  BaseInvoiceInput,
  BaseInvoiceCancelInput,
  BaseInvoiceResponse,
} from './types';
import type { StatusNfe } from '@/db/schema/notas-fiscais';

/**
 * Transições permitidas (§17). Qualquer aresta fora deste mapa é rejeitada.
 * O objetivo é impedir que um webhook fora de ordem, ou um clique repetido,
 * reabram uma nota já resolvida fiscalmente.
 */
export const TRANSICOES_VALIDAS: Record<StatusNfe, StatusNfe[]> = {
  DRAFT: ['ORDER_CREATED'],
  /**
   * ORDER_CREATED também aceita os três status de evento fiscal
   * (NFE_PROCESSING, NFE_AUTHORIZED, NFE_ERROR), além de NFE_REQUESTED.
   *
   * Esta lista existe para impedir que uma mensagem atrasada REABRA uma nota
   * já resolvida fiscalmente. ORDER_CREATED não é isso: é uma nota que ainda
   * nem terminou de ser pedida — `emitirNfeAction` grava ORDER_CREATED antes
   * de chamar `emitirNfe` e só grava NFE_REQUESTED depois que essa chamada
   * retorna (app/actions/notas-fiscais.ts). Se `emitirNfe` estoura timeout
   * (~90s de retries) mas o Base ERP processou a solicitação mesmo assim, o
   * webhook chega com a nota ainda em ORDER_CREATED — e antes desta correção
   * `podeTransicionar` recusava, o evento era marcado `processedAt` e
   * descartado em definitivo (o Base ERP não reentrega algo que já recebeu
   * 200). Resultado real: uma NF-e autorizada (ou rejeitada) na SEFAZ, com o
   * sistema mostrando a nota como não emitida — risco de segunda emissão.
   *
   * Se o Base ERP afirma "autorizada"/"processando"/"erro", a nota ESTÁ
   * nesse estado de verdade, independente de termos terminado a nossa
   * escrita local de NFE_REQUESTED. Aceitar aqui não afrouxa a proteção:
   * corrige o único ponto onde ela estava sendo aplicada a uma nota que
   * ainda não tinha nada para proteger. Documentado em docs/nfe-base-erp.md,
   * seção 5 (estado corrigido por esta mudança).
   *
   * A guarda de `finalizarComoRequested` (app/actions/notas-fiscais.ts,
   * STATUS_QUE_PODEM_VIRAR_REQUESTED) cobre a outra ponta desta corrida: se
   * o webhook mover a nota daqui para NFE_AUTHORIZED enquanto a action de
   * emissão ainda está em voo, aquela escrita condicional não encontra mais
   * ORDER_CREATED/DRAFT e não regride o status.
   */
  ORDER_CREATED: ['NFE_REQUESTED', 'NFE_PROCESSING', 'NFE_AUTHORIZED', 'NFE_ERROR'],
  NFE_REQUESTED: ['NFE_PROCESSING', 'NFE_AUTHORIZED', 'NFE_ERROR'],
  NFE_PROCESSING: ['NFE_AUTHORIZED', 'NFE_ERROR'],
  NFE_AUTHORIZED: ['NFE_CANCEL_REQUESTED'],
  NFE_ERROR: ['NFE_REQUESTED'],
  NFE_CANCEL_REQUESTED: ['NFE_CANCELLED', 'NFE_AUTHORIZED'],
  NFE_CANCELLED: [],
};

export function podeTransicionar(de: StatusNfe, para: StatusNfe): boolean {
  return TRANSICOES_VALIDAS[de]?.includes(para) ?? false;
}

/**
 * Solicita a emissão da NF-e modelo 55.
 *
 * ATENÇÃO (§12, §26): um 200 aqui significa apenas que o Base ERP ACEITOU a
 * solicitação. A nota ainda vai para a SEFAZ. Quem chama esta função deve
 * gravar NFE_REQUESTED/NFE_PROCESSING e esperar o webhook. Nunca NFE_AUTHORIZED.
 */
export async function emitirNfe(
  baseSalesOrderId: string,
): Promise<BaseInvoiceResponse> {
  const payload: BaseInvoiceInput = { type: '55' };
  const { data } = await baseRequest<BaseInvoiceResponse>(
    `/api/v1/salesOrders/${baseSalesOrderId}/invoice`,
    { method: 'POST', body: JSON.stringify(payload) },
  );
  return data;
}

/** Reemissão explícita (§20). Nunca chamada em retry automático. */
export async function reemitirNfe(
  baseSalesOrderId: string,
): Promise<BaseInvoiceResponse> {
  const { data } = await baseRequest<BaseInvoiceResponse>(
    `/api/v1/salesOrders/${baseSalesOrderId}/invoiceReissue`,
    { method: 'PUT' },
  );
  return data;
}

/** Cancelamento (§21). O motivo precisa de 15+ caracteres. */
export async function cancelarNfe(
  baseSalesOrderId: string,
  reason: string,
): Promise<BaseInvoiceResponse> {
  if (reason.trim().length < 15) {
    throw new Error(
      'O motivo do cancelamento precisa ter pelo menos 15 caracteres.',
    );
  }
  const payload: BaseInvoiceCancelInput = { reason: reason.trim() };
  const { data } = await baseRequest<BaseInvoiceResponse>(
    `/api/v1/salesOrders/${baseSalesOrderId}/invoiceCancel`,
    { method: 'PUT', body: JSON.stringify(payload) },
  );
  return data;
}
