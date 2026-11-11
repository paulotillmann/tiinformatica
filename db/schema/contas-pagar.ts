import {
  pgTable,
  pgEnum,
  text,
  timestamp,
  boolean,
  uuid,
  numeric,
  integer,
  date,
  varchar,
} from 'drizzle-orm/pg-core';
import { fornecedores } from './fornecedores';
import { formasPagamento } from './formas-pagamento';
import { users } from './auth';

// ── Enums ────────────────────────────────────────────────────────────────────
export const statusContaPagarEnum = pgEnum('status_conta_pagar', [
  'ABERTO',
  'LIQUIDADO',
  'LIQUIDADO_PARCIAL',
  'CANCELADO',
]);

// ── Contas a Pagar ───────────────────────────────────────────────────────────
export const contasPagar = pgTable('contas_pagar', {
  id: uuid('id').primaryKey().defaultRandom(),
  numero: integer('numero').generatedByDefaultAsIdentity().unique(),

  // Documento / Parcela
  documento: text('documento').notNull(), // Ex: "NF-048912/01", "FAT-2026/08", "DAS-08/26"
  parcela: integer('parcela').notNull().default(1),
  totalParcelas: integer('total_parcelas').notNull().default(1),

  // Favorecido / Fornecedor (Opcional para permitir despesas avulsas/impostos)
  fornecedorId: uuid('fornecedor_id')
    .references(() => fornecedores.id, { onDelete: 'restrict' }),
  fornecedorNome: text('fornecedor_nome'), // Snapshot para performance de listagem

  // Forma de Pagamento Prevista / Efetuada
  formaPagamentoId: uuid('forma_pagamento_id')
    .references(() => formasPagamento.id, { onDelete: 'set null' }),
  formaPagamentoNome: text('forma_pagamento_nome'), // Snapshot

  // Datas
  dataEmissao: timestamp('data_emissao', { withTimezone: true }).notNull().defaultNow(),
  dataVencimento: date('data_vencimento').notNull(),
  dataLiquidacao: timestamp('data_liquidacao', { withTimezone: true }),
  dataCancelamento: timestamp('data_cancelamento', { withTimezone: true }),

  // Valores
  valorOriginal: numeric('valor_original', { precision: 15, scale: 2 }).notNull().default('0'),
  valorJuros: numeric('valor_juros', { precision: 15, scale: 2 }).default('0'),
  valorMulta: numeric('valor_multa', { precision: 15, scale: 2 }).default('0'),
  valorDesconto: numeric('valor_desconto', { precision: 15, scale: 2 }).default('0'),
  valorPago: numeric('valor_pago', { precision: 15, scale: 2 }).default('0'),
  saldoDevedor: numeric('saldo_devedor', { precision: 15, scale: 2 }).notNull().default('0'),

  categoria: text('categoria').default('Fornecedor / Peças'), // 'Fornecedor / Peças', 'Aluguel', 'Combustível', 'Energia', 'Internet', 'Comissão', 'Impostos & Tributos', 'Serviços Terceirizados', 'Folha / Pessoal', 'Outros'
  centroCusto: text('centro_custo').default('Geral'), // 'Geral', 'Loja / Vendas', 'Oficina / Assistência', 'Administrativo', 'TI / Infra'

  // Dados da NF de Compra (quando categoria = Fornecedor / Peças)
  numeroNf: varchar('numero_nf', { length: 20 }),
  serieNf: varchar('serie_nf', { length: 5 }),

  // Itens de Compra — campos de controle
  temItens: boolean('tem_itens').notNull().default(false),
  subtotalItens: numeric('subtotal_itens', { precision: 15, scale: 2 }).default('0'),
  valorFrete: numeric('valor_frete', { precision: 15, scale: 2 }).default('0'),
  valorOutrasDespesas: numeric('valor_outras_despesas', { precision: 15, scale: 2 }).default('0'),

  // Dados Bancários e Pagamento Rápido
  codigoBarras: text('codigo_barras'), // Linha digitável ou código de barras
  chavePix: text('chave_pix'),         // Chave PIX do fornecedor/favorecido
  comprovanteUrl: text('comprovante_url'),

  // Status
  status: statusContaPagarEnum('status').notNull().default('ABERTO'),

  // Observações
  observacoes: text('observacoes'),
  motivoCancelamento: text('motivo_cancelamento'),

  // Status e controle
  ativo: boolean('ativo').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ── Log dos resumos financeiros enviados no WhatsApp ─────────────────────────
// Preenchida pela Edge Function `resumo-financeiro-diario` (cron diário às 07:00
// ou disparo manual). Uma linha por tentativa de envio (por usuário e por tipo:
// CONTAS_PAGAR ou CONTAS_RECEBER).
export const financeiroNotificacoes = pgTable('financeiro_notificacoes', {
  id: uuid('id').primaryKey().defaultRandom(),

  // Tipo de resumo: 'CONTAS_PAGAR' | 'CONTAS_RECEBER'
  tipo: text('tipo').notNull(),
  // Origem do disparo: 'CRON' | 'MANUAL'
  origem: text('origem').notNull().default('CRON'),
  dataReferencia: date('data_referencia').notNull(),
  qtdVencendoHoje: integer('qtd_vencendo_hoje').notNull().default(0),
  qtdEmAtraso: integer('qtd_em_atraso').notNull().default(0),
  valorTotal: numeric('valor_total', { precision: 15, scale: 2 }).notNull().default('0'),

  // Destinatário
  usuarioId: text('usuario_id').references(() => users.id, { onDelete: 'set null' }),
  usuarioNome: text('usuario_nome'),
  telefone: text('telefone'),

  // Resultado do envio: ENVIADO | ERRO | SEM_TELEFONE
  status: text('status').notNull(),
  erro: text('erro'),
  providerId: text('provider_id'),

  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ── Tipos inferidos ──────────────────────────────────────────────────────────
export type ContaPagar = typeof contasPagar.$inferSelect;
export type NewContaPagar = typeof contasPagar.$inferInsert;
export type FinanceiroNotificacao = typeof financeiroNotificacoes.$inferSelect;
