// Requests ────────────────────────────────────────────────────────────────────

export interface BaseCustomerInput {
  name: string;
  cpfCnpj: string;
  email?: string;
  mobilePhone?: string;
  externalReference: string;
}

export interface BaseProductInput {
  name: string;
  code: string;
  ncm: string;
  unit: string;
  salePrice: number;
  externalReference: string;
}

/** Modalidades de frete conhecidas na referência do Base ERP (§9 Etapa 4). */
export type TipoFrete =
  | 'EMITENTE'
  | 'DESTINATARIO'
  | 'TERCEIROS'
  | 'SEM_FRETE';

export interface BaseSalesOrderItemInput {
  productId: number;
  unitPrice: number;
  quantity: number;
}

export interface BaseSalesOrderInput {
  number: number;
  issueDate: string; // YYYY-MM-DD
  customerId: number;
  externalReference: string;
  typeOfShipping: TipoFrete;
  orderItems: BaseSalesOrderItemInput[];
}

/** Modelo do documento fiscal. 55 = NF-e, 65 = NFC-e (§11). */
export interface BaseInvoiceInput {
  type: '55' | '65';
}

export interface BaseInvoiceCancelInput {
  /** Mínimo de 15 caracteres, exigência da SEFAZ (§21). */
  reason: string;
}

// Responses ───────────────────────────────────────────────────────────────────
// O schema exato de resposta não está documentado campo a campo na spec.
// Modelamos o que é consumido, com o resto passando por índice.

export interface BaseEntityResponse {
  id: number;
  externalReference?: string;
  [key: string]: unknown;
}

export interface BaseInvoiceResponse {
  id?: number | string;
  status?: string;
  [key: string]: unknown;
}

// Webhook ─────────────────────────────────────────────────────────────────────

export type BaseWebhookEventType =
  | 'INVOICE_NFE_CREATED'
  | 'INVOICE_NFE_AUTHORIZED'
  | 'INVOICE_NFE_ERROR';

/**
 * O §27 é explícito: "o nome exato dos campos do payload deve ser implementado
 * a partir do payload real/documentação atual, sem assumir nomes não
 * documentados". Por isso tratamos o payload como aberto e extraímos os campos
 * com fallbacks tolerantes em webhook-handler.ts, em vez de fixar um schema
 * que pode não bater com o que o Base ERP envia de verdade.
 */
export interface BaseWebhookPayload {
  event?: string;
  id?: string;
  [key: string]: unknown;
}
