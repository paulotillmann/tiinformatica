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
  ORDER_CREATED: ['NFE_REQUESTED'],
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
