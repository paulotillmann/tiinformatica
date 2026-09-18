import type { StatusNfe } from '@/db/schema/notas-fiscais';
import type { NotaFiscalRow } from '@/app/actions/notas-fiscais';

export type { NotaFiscalRow, StatusNfe };

export interface StatusVisual {
  rotulo: string;
  variante: 'sucesso' | 'processando' | 'erro' | 'neutro';
}

/**
 * Tradução dos estados técnicos para o vocabulário do operador.
 * Ninguém no balcão sabe o que é "NFE_PROCESSING".
 */
export const STATUS_NFE_VISUAL: Record<StatusNfe, StatusVisual> = {
  DRAFT: { rotulo: 'Rascunho', variante: 'neutro' },
  ORDER_CREATED: { rotulo: 'Pedido criado', variante: 'processando' },
  NFE_REQUESTED: { rotulo: 'Solicitada', variante: 'processando' },
  NFE_PROCESSING: { rotulo: 'Processando na SEFAZ', variante: 'processando' },
  NFE_AUTHORIZED: { rotulo: 'Autorizada SEFAZ', variante: 'sucesso' },
  NFE_ERROR: { rotulo: 'Rejeitada', variante: 'erro' },
  NFE_CANCEL_REQUESTED: { rotulo: 'Cancelamento enviado', variante: 'processando' },
  NFE_CANCELLED: { rotulo: 'Cancelada', variante: 'neutro' },
};

/** Formata a chave de 44 dígitos em blocos de 4, como no DANFE. */
export function formatarChaveAcesso(chave: string | null): string {
  if (!chave) return '—';
  return chave.replace(/\D/g, '').replace(/(.{4})/g, '$1 ').trim();
}

export function formatarMoeda(valor: string | number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(Number(valor));
}
