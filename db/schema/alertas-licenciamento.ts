import {
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
  numeric,
  integer,
  date,
} from 'drizzle-orm/pg-core';
import { vendas, vendaItens } from './vendas';
import { clientes } from './clientes';
import { produtos } from './produtos';

// ── Alertas de Contratos de Licenciamento ────────────────────────────────────
export const alertasContratosLicenciamento = pgTable('alertas_contratos_licenciamento', {
  id: uuid('id').primaryKey().defaultRandom(),
  codigo: integer('codigo').generatedByDefaultAsIdentity().unique(),

  // Referências
  vendaId: uuid('venda_id').references(() => vendas.id, { onDelete: 'set null' }),
  vendaItemId: uuid('venda_item_id').references(() => vendaItens.id, { onDelete: 'set null' }),
  clienteId: uuid('cliente_id').references(() => clientes.id, { onDelete: 'set null' }),
  clienteNome: text('cliente_nome'),

  produtoId: uuid('produto_id')
    .notNull()
    .references(() => produtos.id, { onDelete: 'restrict' }),
  produtoDescricao: text('produto_descricao').notNull(),
  quantidade: numeric('quantidade', { precision: 15, scale: 3 }).notNull().default('1'),

  // Regras de licença
  prazoLicencaValor: integer('prazo_licenca_valor'),
  prazoLicencaUnidade: varchar('prazo_licenca_unidade', { length: 10 }), // 'DIAS' | 'MESES'
  dataInicio: date('data_inicio').notNull(),
  dataVencimento: date('data_vencimento').notNull(),

  // Status do alerta/contrato: 'ATIVO' | 'VENCENDO' | 'VENCIDO' | 'RENOVADO' | 'CANCELADO'
  status: varchar('status', { length: 20 }).notNull().default('ATIVO'),
  observacoes: text('observacoes'),

  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ── Tipos inferidos ──────────────────────────────────────────────────────────
export type AlertaContratoLicenciamento = typeof alertasContratosLicenciamento.$inferSelect;
export type NewAlertaContratoLicenciamento = typeof alertasContratosLicenciamento.$inferInsert;
