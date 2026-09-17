import {
  pgTable,
  pgEnum,
  text,
  timestamp,
  boolean,
  uuid,
  numeric,
  integer,
  jsonb,
  unique,
} from 'drizzle-orm/pg-core';
import { vendas } from './vendas';
import { clientes } from './clientes';
import { users } from './auth';

// ── Enums ────────────────────────────────────────────────────────────────────
// Máquina de estados fiscal (§17 da spec). A ordem aqui é a ordem do fluxo.
export const statusNfeEnum = pgEnum('status_nfe', [
  'DRAFT',
  'ORDER_CREATED',
  'NFE_REQUESTED',
  'NFE_PROCESSING',
  'NFE_AUTHORIZED',
  'NFE_ERROR',
  'NFE_CANCEL_REQUESTED',
  'NFE_CANCELLED',
]);

// 55 = NF-e de produto. 65 (NFC-e) existe no Base ERP mas não é usado neste
// projeto — o enum registra a possibilidade sem habilitar o fluxo.
export const modeloNfeEnum = pgEnum('modelo_nfe', ['55', '65']);

export const providerIntegracaoEnum = pgEnum('provider_integracao', [
  'BASE_ERP',
  'ASAAS',
]);

// ── Notas Fiscais ────────────────────────────────────────────────────────────
export const notasFiscais = pgTable('notas_fiscais', {
  id: uuid('id').primaryKey().defaultRandom(),
  codigo: integer('codigo').generatedByDefaultAsIdentity().unique(),

  // Origem interna
  vendaId: uuid('venda_id')
    .notNull()
    .references(() => vendas.id, { onDelete: 'restrict' }),
  vendaNumero: integer('venda_numero'),
  clienteId: uuid('cliente_id').references(() => clientes.id, {
    onDelete: 'restrict',
  }),
  clienteNome: text('cliente_nome'),

  // Identificação externa
  provider: providerIntegracaoEnum('provider').notNull().default('BASE_ERP'),
  modelo: modeloNfeEnum('modelo').notNull().default('55'),
  externalReference: text('external_reference').notNull(),
  baseSalesOrderId: text('base_sales_order_id'),
  baseInvoiceId: text('base_invoice_id'),

  // Estado
  status: statusNfeEnum('status').notNull().default('DRAFT'),

  // Dados fiscais retornados pela SEFAZ
  numero: text('numero'),
  serie: text('serie'),
  chaveAcesso: text('chave_acesso'),
  protocolo: text('protocolo'),
  xmlUrl: text('xml_url'),
  danfeUrl: text('danfe_url'),

  // Valores (snapshot no momento da emissão)
  valorTotal: numeric('valor_total', { precision: 15, scale: 2 })
    .notNull()
    .default('0'),

  // Erro
  erroCodigo: text('erro_codigo'),
  erroMensagem: text('erro_mensagem'),

  // Cancelamento
  motivoCancelamento: text('motivo_cancelamento'),

  // Datas do ciclo fiscal
  requestedAt: timestamp('requested_at', { withTimezone: true }),
  authorizedAt: timestamp('authorized_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),

  // Quem emitiu
  emitidoPorId: text('emitido_por_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  emitidoPorNome: text('emitido_por_nome'),

  ativo: boolean('ativo').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// ── Requisições de integração (§22 integration_requests) ─────────────────────
// Guarda a chave de idempotência ANTES da primeira tentativa (§10, §25).
export const integracaoRequisicoes = pgTable(
  'integracao_requisicoes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    provider: providerIntegracaoEnum('provider').notNull().default('BASE_ERP'),
    operation: text('operation').notNull(), // ex: 'createSalesOrder'
    idempotencyKey: text('idempotency_key').notNull(),
    entityId: text('entity_id'), // id interno da entidade (ex: venda.id)
    requestPayload: jsonb('request_payload'),
    responsePayload: jsonb('response_payload'),
    httpStatus: integer('http_status'),
    status: text('status').notNull().default('PENDING'), // PENDING|SUCCESS|ERROR
    correlationId: text('correlation_id'),
    durationMs: integer('duration_ms'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // Uma operação + chave = uma requisição. É isto que impede duplicidade
    // quando a mesma venda é reenviada (§10).
    unique().on(table.provider, table.operation, table.idempotencyKey),
    // Uma operação + entidade = uma requisição. A chave sozinha não bastava:
    // como ela é um UUID aleatório gerado no momento do insert, duas
    // chamadas concorrentes para a MESMA entidade geram duas chaves
    // diferentes e as duas passam pela unique acima, criando dois pedidos no
    // Base ERP. Esta é a constraint que de fato impede a corrida (C17).
    unique().on(table.provider, table.operation, table.entityId),
  ],
);

// ── Eventos de webhook (§15) ─────────────────────────────────────────────────
export const webhookEventos = pgTable(
  'webhook_eventos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    provider: providerIntegracaoEnum('provider').notNull().default('BASE_ERP'),
    eventId: text('event_id').notNull(),
    eventType: text('event_type').notNull(),
    payload: jsonb('payload').notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    erroProcessamento: text('erro_processamento'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // Unicidade exigida pela spec: provider + event_id (§15).
    unique().on(table.provider, table.eventId),
  ],
);

// ── Tipos inferidos ──────────────────────────────────────────────────────────
export type NotaFiscal = typeof notasFiscais.$inferSelect;
export type NewNotaFiscal = typeof notasFiscais.$inferInsert;
export type IntegracaoRequisicao = typeof integracaoRequisicoes.$inferSelect;
export type NewIntegracaoRequisicao = typeof integracaoRequisicoes.$inferInsert;
export type WebhookEvento = typeof webhookEventos.$inferSelect;
export type NewWebhookEvento = typeof webhookEventos.$inferInsert;
export type StatusNfe = (typeof statusNfeEnum.enumValues)[number];
