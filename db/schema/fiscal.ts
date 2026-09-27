import {
  pgTable,
  text,
  timestamp,
  boolean,
  uuid,
  integer,
  char,
  numeric,
  jsonb,
  index,
  uniqueIndex,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

// ── Módulo fiscal (NF-e modelo 55 via Notaas) ────────────────────────────────
// Tabelas isoladas do restante do ERP: nenhuma coluna de outra tabela aponta
// para cá, e daqui só sai `origem_id` (sem FK) para a venda que originar a nota.
//
// Segredos NÃO moram aqui: a API key da Notaas, o segredo do webhook e a senha
// do certificado A1 ficam em Supabase Secrets, lidos só pelas Edge Functions.
// As três tabelas têm RLS ligado e nenhum acesso para anon/authenticated —
// quem lê e escreve é o app (Drizzle, role postgres) e as Edge Functions
// (service_role), ambos fora do alcance do navegador.

export const AMBIENTES_FISCAIS = ['homologacao', 'producao'] as const;
export type AmbienteFiscal = (typeof AMBIENTES_FISCAIS)[number];

// Estados devolvidos por GET /nfe/invoices/{id}/status na Notaas.
export const STATUS_NFE = [
  'queued',
  'processing',
  'issued',
  'error',
  'cancelled',
  'inutilized',
] as const;
export type StatusNfe = (typeof STATUS_NFE)[number];

// ── Configuração do emitente ─────────────────────────────────────────────────
// O sistema é de uma empresa só, então vale no máximo uma linha ativa (índice
// parcial abaixo). `empresa_id` fica reservado, sem FK, porque ainda não existe
// tabela de empresas para apontar.
export const fiscalConfiguracoes = pgTable(
  'fiscal_configuracoes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id'),
    ativo: boolean('ativo').notNull().default(true),
    ambiente: text('ambiente').notNull().default('homologacao'),

    // Empresa emitente
    cnpj: text('cnpj').notNull(), // só dígitos
    razaoSocial: text('razao_social').notNull(),
    nomeFantasia: text('nome_fantasia'),
    inscricaoEstadual: text('inscricao_estadual').notNull(), // dígitos ou ISENTO
    inscricaoMunicipal: text('inscricao_municipal'),
    crt: integer('crt').notNull(),

    // NF-e
    serieNfe: integer('serie_nfe').notNull().default(1),
    naturezaOperacaoPadrao: text('natureza_operacao_padrao').notNull(),

    // Endereço
    cep: text('cep').notNull(),
    logradouro: text('logradouro').notNull(),
    numero: text('numero').notNull(),
    complemento: text('complemento'),
    bairro: text('bairro').notNull(),
    cidade: text('cidade').notNull(),
    codigoMunicipioIbge: text('codigo_municipio_ibge').notNull(),
    uf: char('uf', { length: 2 }).notNull(),

    // Contato
    emailFiscal: text('email_fiscal'),
    telefone: text('telefone'),

    // Certificado A1 — só metadados; o arquivo e a senha vão direto à Notaas
    certificadoStatus: text('certificado_status'),
    certificadoValidade: timestamp('certificado_validade', { withTimezone: true }),

    // Validação
    configuracaoValidada: boolean('configuracao_validada').notNull().default(false),
    validadaEm: timestamp('validada_em', { withTimezone: true }),
    ultimoTesteEm: timestamp('ultimo_teste_em', { withTimezone: true }),
    ultimoTesteResultado: jsonb('ultimo_teste_resultado'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('fiscal_configuracoes_unica_ativa_idx')
      .on(table.ativo)
      .where(sql`${table.ativo} = true`),
    check('fiscal_configuracoes_ambiente_check', sql`${table.ambiente} IN ('homologacao', 'producao')`),
    check('fiscal_configuracoes_cnpj_check', sql`${table.cnpj} ~ '^[0-9]{14}$'`),
    check('fiscal_configuracoes_crt_check', sql`${table.crt} BETWEEN 1 AND 4`),
    check('fiscal_configuracoes_serie_check', sql`${table.serieNfe} BETWEEN 0 AND 999`),
    check('fiscal_configuracoes_ibge_check', sql`${table.codigoMunicipioIbge} ~ '^[0-9]{7}$'`),
    check('fiscal_configuracoes_cep_check', sql`${table.cep} ~ '^[0-9]{8}$'`),
  ],
);

// ── Documentos NF-e ──────────────────────────────────────────────────────────
// Preenchida a partir da Parte 2 (emissão). `invoice_id` é o id devolvido pela
// Notaas no 202 de POST /nfe/emitir.
export const nfeDocumentos = pgTable(
  'nfe_documentos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id'),
    origemId: uuid('origem_id'),
    invoiceId: text('invoice_id').unique(),
    modelo: integer('modelo').notNull().default(55),
    ambiente: text('ambiente').notNull(),
    status: text('status').notNull().default('queued'),

    numero: integer('numero'),
    serie: integer('serie'),
    chaveAcesso: text('chave_acesso'),
    protocolo: text('protocolo'),
    codigoStatus: integer('codigo_status'),
    motivo: text('motivo'),

    valorProdutos: numeric('valor_produtos', { precision: 14, scale: 2 }),
    valorTotal: numeric('valor_total', { precision: 14, scale: 2 }),
    valorTributos: numeric('valor_tributos', { precision: 14, scale: 2 }),

    destinatarioDocumento: text('destinatario_documento'),
    destinatarioNome: text('destinatario_nome'),
    destinatarioUf: char('destinatario_uf', { length: 2 }),

    payloadEnvio: jsonb('payload_envio'),
    retornoApi: jsonb('retorno_api'),
    erroDetalhes: jsonb('erro_detalhes'),

    emitidaEm: timestamp('emitida_em', { withTimezone: true }),
    canceladaEm: timestamp('cancelada_em', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('nfe_documentos_chave_acesso_idx')
      .on(table.chaveAcesso)
      .where(sql`${table.chaveAcesso} IS NOT NULL`),
    index('nfe_documentos_origem_idx').on(table.origemId),
    index('nfe_documentos_status_idx').on(table.status),
    index('nfe_documentos_created_at_idx').on(table.createdAt.desc()),
    check('nfe_documentos_ambiente_check', sql`${table.ambiente} IN ('homologacao', 'producao')`),
    check(
      'nfe_documentos_status_check',
      sql`${table.status} IN ('queued', 'processing', 'issued', 'error', 'cancelled', 'inutilized')`,
    ),
  ],
);

// ── Eventos de webhook ───────────────────────────────────────────────────────
// Registro bruto de cada entrega da Notaas. `delivery_id` é único (NULLs não
// conflitam) para que os retries da Notaas não gerem linhas duplicadas.
export const nfeEventos = pgTable(
  'nfe_eventos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    nfeDocumentoId: uuid('nfe_documento_id').references(() => nfeDocumentos.id, {
      onDelete: 'set null',
    }),
    invoiceId: text('invoice_id'),
    evento: text('evento').notNull(),
    deliveryId: text('delivery_id').unique(),
    payload: jsonb('payload').notNull(),
    assinaturaVerificada: boolean('assinatura_verificada').notNull().default(false),
    processadoEm: timestamp('processado_em', { withTimezone: true }),
    recebidoEm: timestamp('recebido_em', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('nfe_eventos_invoice_id_idx').on(table.invoiceId),
    index('nfe_eventos_documento_idx').on(table.nfeDocumentoId),
  ],
);

// ── Tipos inferidos ──────────────────────────────────────────────────────────
export type FiscalConfiguracao = typeof fiscalConfiguracoes.$inferSelect;
export type NewFiscalConfiguracao = typeof fiscalConfiguracoes.$inferInsert;
export type NfeDocumento = typeof nfeDocumentos.$inferSelect;
export type NfeEvento = typeof nfeEventos.$inferSelect;
