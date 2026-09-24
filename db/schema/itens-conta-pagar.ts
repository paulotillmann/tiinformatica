import {
  pgTable,
  text,
  timestamp,
  uuid,
  numeric,
  integer,
} from 'drizzle-orm/pg-core';
import { contasPagar } from './contas-pagar';
import { produtos } from './produtos';

// ── Itens de Compra do Contas a Pagar ────────────────────────────────────────
export const itensContaPagar = pgTable('itens_conta_pagar', {
  id: uuid('id').primaryKey().defaultRandom(),

  // Referências
  contaPagarId: uuid('conta_pagar_id')
    .notNull()
    .references(() => contasPagar.id, { onDelete: 'cascade' }),
  produtoId: uuid('produto_id')
    .notNull()
    .references(() => produtos.id, { onDelete: 'restrict' }),

  // Snapshot do produto (para histórico)
  produtoDescricao: text('produto_descricao').notNull(),
  produtoUnidade: text('produto_unidade').notNull().default('UND'),

  // Quantidades e valores
  quantidade: numeric('quantidade', { precision: 15, scale: 3 }).notNull(),
  valorUnitario: numeric('valor_unitario', { precision: 15, scale: 2 }).notNull(),
  valorTotalItem: numeric('valor_total_item', { precision: 15, scale: 2 }).notNull().default('0'),

  // Ordem de exibição
  ordem: integer('ordem').notNull().default(0),

  // Controle
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ── Tipos inferidos ──────────────────────────────────────────────────────────
export type ItemContaPagar = typeof itensContaPagar.$inferSelect;
export type NewItemContaPagar = typeof itensContaPagar.$inferInsert;
