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
  primaryKey,
  customType,
  type AnyPgColumn,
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

// `submitting` é interno: o documento foi gravado e o envio a POST /nfe/emitir
// pode estar em curso, mas ainda não há invoiceId. Os demais são os estados
// devolvidos por GET /nfe/invoices/{id}/status na Notaas. `draft`/`ready`
// existem só na tela de preparação e nunca chegam ao banco.
export const STATUS_NFE = [
  'submitting',
  'queued',
  'processing',
  'issued',
  'error',
  'cancelled',
  'inutilized',
] as const;
export type StatusNfe = (typeof STATUS_NFE)[number];

// Estados que ocupam a vaga única de NF-e da origem (índice parcial
// nfe_documentos_origem_ativa_idx). `error`, `cancelled` e `inutilized` ficam
// fora: com eles uma nova tentativa, explícita, pode ser criada.
export const STATUS_NFE_ATIVOS = ['submitting', 'queued', 'processing', 'issued'] as const;

export const ORIGENS_NFE = ['venda'] as const;
export type OrigemNfe = (typeof ORIGENS_NFE)[number];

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
// Uma linha por TENTATIVA de emissão. `invoice_id` é o id devolvido pela Notaas
// no 202 de POST /nfe/emitir.
//
// Idempotência (Parte 2) — a Notaas não aceita chave de idempotência, então a
// proteção é toda nossa:
//   - no máximo um documento em estado ativo por origem (índice parcial
//     nfe_documentos_origem_ativa_idx); uma nota `issued` bloqueia qualquer
//     outra para a mesma venda;
//   - `chave_idempotencia` = `venda:<origem_id>:t<tentativa>`, gerada pelo banco
//     e única — uso interno, não vai para a Notaas;
//   - retry só depois de `error`, em linha nova com `tentativa + 1` apontando
//     para a anterior (`documento_anterior_id`); a anterior não é reescrita;
//   - `envio_iniciado_em` é gravado uma única vez, pelo UPDATE atômico que
//     autoriza a chamada à Notaas.
// As regras que atravessam linhas (anterior em `error`, mesma origem,
// tentativa seguinte) e a imutabilidade do histórico ficam no trigger
// nfe_documentos_protege_historico, escrito à mão na 0012.
export const nfeDocumentos = pgTable(
  'nfe_documentos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id'),
    origemTipo: text('origem_tipo').notNull(),
    origemId: uuid('origem_id').notNull(),
    tentativa: integer('tentativa').notNull().default(1),
    chaveIdempotencia: text('chave_idempotencia')
      .notNull()
      .unique()
      .generatedAlwaysAs(sql`"origem_tipo" || ':' || "origem_id"::text || ':t' || "tentativa"::text`),
    documentoAnteriorId: uuid('documento_anterior_id')
      .unique()
      .references((): AnyPgColumn => nfeDocumentos.id, { onDelete: 'restrict' }),
    invoiceId: text('invoice_id').unique(),
    modelo: integer('modelo').notNull().default(55),
    ambiente: text('ambiente').notNull(),
    status: text('status').notNull().default('submitting'),

    numero: integer('numero'),
    serie: integer('serie'),
    chaveAcesso: text('chave_acesso'),
    protocolo: text('protocolo'),
    codigoStatus: integer('codigo_status'),
    motivo: text('motivo'),
    // tpAmb informado pela Notaas (202, webhook ou consulta de status):
    // 1 = produção, 2 = homologação, NULL = ainda não informado. Gravado uma
    // vez; valor posterior diferente vira divergência, não sobrescreve.
    tpAmb: integer('tp_amb'),

    valorProdutos: numeric('valor_produtos', { precision: 14, scale: 2 }),
    valorTotal: numeric('valor_total', { precision: 14, scale: 2 }),
    valorTributos: numeric('valor_tributos', { precision: 14, scale: 2 }),

    destinatarioDocumento: text('destinatario_documento'),
    destinatarioNome: text('destinatario_nome'),
    destinatarioUf: char('destinatario_uf', { length: 2 }),

    // Cópia sanitizada (sem segredos) de venda, destinatário, itens,
    // classificação fiscal, pagamento e emitente usados nesta tentativa.
    snapshot: jsonb('snapshot'),
    payloadEnvio: jsonb('payload_envio'),
    // SHA-256 (hex) da forma canônica de payload_envio: o que foi conferido na
    // preparação é o que será enviado.
    payloadHash: text('payload_hash'),
    retornoApi: jsonb('retorno_api'),
    erroDetalhes: jsonb('erro_detalhes'),

    // Controle do envio a POST /nfe/emitir
    envioIniciadoEm: timestamp('envio_iniciado_em', { withTimezone: true }),
    // Trava de processamento: uma execução da Edge nfe-emitir adquiriu o
    // direito de chamar a Notaas por este documento. Só existe enquanto a
    // chamada não tem resultado registrado. Não expira: marcador abandonado
    // (Edge caiu no meio) bloqueia o documento até conciliação explícita.
    envioProcessandoEm: timestamp('envio_processando_em', { withTimezone: true }),
    // Houve chamada à Notaas e não se sabe se ela criou a nota (timeout, 5xx,
    // resposta ilegível). Nunca há reenvio automático; exige conferência no
    // painel da Notaas. NÃO indica envio em andamento (isso é o campo acima).
    envioIncerto: boolean('envio_incerto').notNull().default(false),
    statusConsultadoEm: timestamp('status_consultado_em', { withTimezone: true }),
    // users.id (Better-Auth) de quem pediu a emissão; sem FK, como origem_id.
    solicitadoPor: text('solicitado_por'),

    emitidaEm: timestamp('emitida_em', { withTimezone: true }),
    canceladaEm: timestamp('cancelada_em', { withTimezone: true }),
    // Pedido de cancelamento em aberto (0018): os três juntos ou nenhum. Só
    // mudam com a nota autorizada; cancelada_em é preenchida pelo gatilho na
    // passagem issued → cancelled.
    cancelamentoMotivo: text('cancelamento_motivo'),
    cancelamentoSolicitadoEm: timestamp('cancelamento_solicitado_em', { withTimezone: true }),
    cancelamentoSolicitadoPor: text('cancelamento_solicitado_por'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('nfe_documentos_chave_acesso_idx')
      .on(table.chaveAcesso)
      .where(sql`${table.chaveAcesso} IS NOT NULL`),
    uniqueIndex('nfe_documentos_origem_ativa_idx')
      .on(table.origemTipo, table.origemId)
      .where(sql`${table.status} IN ('submitting', 'queued', 'processing', 'issued')`),
    index('nfe_documentos_origem_idx').on(table.origemId),
    index('nfe_documentos_status_idx').on(table.status),
    index('nfe_documentos_created_at_idx').on(table.createdAt.desc()),
    check('nfe_documentos_ambiente_check', sql`${table.ambiente} IN ('homologacao', 'producao')`),
    check(
      'nfe_documentos_status_check',
      sql`${table.status} IN ('submitting', 'queued', 'processing', 'issued', 'error', 'cancelled', 'inutilized')`,
    ),
    check('nfe_documentos_origem_tipo_check', sql`${table.origemTipo} IN ('venda')`),
    check(
      'nfe_documentos_cancelamento_motivo_check',
      sql`${table.cancelamentoMotivo} IS NULL OR char_length(${table.cancelamentoMotivo}) BETWEEN 15 AND 255`,
    ),
    check(
      'nfe_documentos_cancelamento_pedido_check',
      sql`(${table.cancelamentoMotivo} IS NULL) = (${table.cancelamentoSolicitadoEm} IS NULL) AND (${table.cancelamentoMotivo} IS NULL) = (${table.cancelamentoSolicitadoPor} IS NULL)`,
    ),
    // Primeira tentativa não tem anterior; da segunda em diante, tem.
    check(
      'nfe_documentos_tentativa_check',
      sql`${table.tentativa} >= 1 AND (${table.tentativa} = 1) = (${table.documentoAnteriorId} IS NULL)`,
    ),
    check('nfe_documentos_anterior_check', sql`${table.documentoAnteriorId} <> ${table.id}`),
    check('nfe_documentos_payload_hash_check', sql`${table.payloadHash} ~ '^[0-9a-f]{64}$'`),
    check('nfe_documentos_tp_amb_check', sql`${table.tpAmb} IS NULL OR ${table.tpAmb} IN (1, 2)`),
    // Só se envia o que foi gravado e conferido.
    check(
      'nfe_documentos_envio_payload_check',
      sql`${table.envioIniciadoEm} IS NULL OR (${table.payloadEnvio} IS NOT NULL AND ${table.payloadHash} IS NOT NULL)`,
    ),
    check(
      'nfe_documentos_envio_incerto_check',
      sql`NOT ${table.envioIncerto} OR ${table.envioIniciadoEm} IS NOT NULL`,
    ),
    // Processamento só depois da reivindicação, e só enquanto não há
    // resultado: registrar o resultado (invoiceId, error ou incerto) tem de
    // liberar o marcador na mesma escrita.
    check(
      'nfe_documentos_envio_processando_check',
      sql`${table.envioProcessandoEm} IS NULL OR (${table.envioIniciadoEm} IS NOT NULL AND ${table.status} = 'submitting' AND ${table.invoiceId} IS NULL AND NOT ${table.envioIncerto})`,
    ),
    // invoiceId só existe depois de um envio, e os estados da Notaas só existem
    // com invoiceId.
    check(
      'nfe_documentos_invoice_envio_check',
      sql`${table.invoiceId} IS NULL OR ${table.envioIniciadoEm} IS NOT NULL`,
    ),
    check(
      'nfe_documentos_status_invoice_check',
      sql`${table.status} NOT IN ('queued', 'processing', 'issued', 'cancelled', 'inutilized') OR ${table.invoiceId} IS NOT NULL`,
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

// ── XML autorizado (migration 0017) ──────────────────────────
// Cópia PRINCIPAL do nfeProc devolvido pela Notaas: os BYTES originais, com o
// SHA-256 conferido pelo próprio banco (CHECK com sha256(xml)). Só inserção:
// triggers recusam UPDATE, DELETE e TRUNCATE; o INSERT só aceita NF-e
// autorizada/cancelada, com invoice_id e chave, do mesmo ambiente. RLS ligado
// sem políticas (só o backend). Entra em todo pg_dump (backup leva os XMLs).
const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({ dataType: () => 'bytea' });

export const nfeXmlAutorizados = pgTable(
  'nfe_xml_autorizados',
  {
    documentoId: uuid('documento_id')
      .primaryKey()
      .references(() => nfeDocumentos.id, { onDelete: 'restrict' }),
    ambiente: text('ambiente').notNull(),
    xml: bytea('xml').notNull(),
    sha256: text('sha256').notNull().unique(),
    bytes: integer('bytes').notNull(),
    origem: text('origem').notNull().default('notaas'),
    obtidoEm: timestamp('obtido_em', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('nfe_xml_autorizados_ambiente_check', sql`${table.ambiente} IN ('homologacao', 'producao')`),
    check('nfe_xml_autorizados_origem_check', sql`${table.origem} IN ('notaas')`),
    check('nfe_xml_autorizados_bytes_check', sql`${table.bytes} = octet_length(${table.xml}) AND ${table.bytes} BETWEEN 1 AND 5000000`),
    check('nfe_xml_autorizados_sha256_check', sql`${table.sha256} = encode(sha256(${table.xml}), 'hex')`),
  ],
);

// ── XML de evento da NF-e (migration 0020) ───────────────────
// Cópia PRINCIPAL do XML de um EVENTO da nota (hoje só o cancelamento:
// procEventoNFe, tpEvento 110111), com as mesmas garantias de
// nfe_xml_autorizados: bytes originais, SHA-256 conferido pelo banco, só
// inserção, um por documento e tipo. O INSERT só aceita nota cancelada, do
// mesmo ambiente do documento.
export const TIPOS_EVENTO_XML = ['cancelamento'] as const;
export type TipoEventoXml = (typeof TIPOS_EVENTO_XML)[number];

export const nfeXmlEventos = pgTable(
  'nfe_xml_eventos',
  {
    documentoId: uuid('documento_id')
      .notNull()
      .references(() => nfeDocumentos.id, { onDelete: 'restrict' }),
    tipo: text('tipo').notNull(),
    ambiente: text('ambiente').notNull(),
    xml: bytea('xml').notNull(),
    sha256: text('sha256').notNull().unique(),
    bytes: integer('bytes').notNull(),
    // nProt do retorno do evento (registro do cancelamento na SEFAZ).
    protocolo: text('protocolo').notNull(),
    origem: text('origem').notNull().default('notaas'),
    obtidoEm: timestamp('obtido_em', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.documentoId, table.tipo] }),
    check('nfe_xml_eventos_tipo_check', sql`${table.tipo} IN ('cancelamento')`),
    check('nfe_xml_eventos_ambiente_check', sql`${table.ambiente} IN ('homologacao', 'producao')`),
    check('nfe_xml_eventos_origem_check', sql`${table.origem} IN ('notaas')`),
    check('nfe_xml_eventos_bytes_check', sql`${table.bytes} = octet_length(${table.xml}) AND ${table.bytes} BETWEEN 1 AND 5000000`),
    check('nfe_xml_eventos_sha256_check', sql`${table.sha256} = encode(sha256(${table.xml}), 'hex')`),
    check('nfe_xml_eventos_protocolo_check', sql`${table.protocolo} ~ '^[0-9]{1,30}$'`),
  ],
);

// ── Entrega por e-mail ao destinatário (migration 0021) ──────
// Um registro por envio (comprovante da entrega do XML ao destinatário).
// Nasce em 'enviando' e muda UMA vez para o resultado; nada mais muda e nada
// é apagado (gatilho nfe_envios_email_ciclo, fora do Drizzle). Só um envio
// em andamento por documento (índice único parcial).
export const STATUS_ENVIO_EMAIL = ['enviando', 'enviado', 'recusado', 'incerto'] as const;
export type StatusEnvioEmail = (typeof STATUS_ENVIO_EMAIL)[number];

export const nfeEnviosEmail = pgTable(
  'nfe_envios_email',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    documentoId: uuid('documento_id')
      .notNull()
      .references(() => nfeDocumentos.id, { onDelete: 'restrict' }),
    tipo: text('tipo').notNull(),
    destinatario: text('destinatario').notNull(),
    copia: text('copia'),
    // [{ nome, tipo, sha256, bytes }] — nunca o conteúdo.
    anexos: jsonb('anexos').notNull().default(sql`'[]'::jsonb`),
    status: text('status').notNull().default('enviando'),
    messageId: text('message_id'),
    resposta: text('resposta'),
    solicitadoPor: text('solicitado_por').notNull(),
    criadoEm: timestamp('criado_em', { withTimezone: true }).notNull().defaultNow(),
    concluidoEm: timestamp('concluido_em', { withTimezone: true }),
  },
  (table) => [
    index('nfe_envios_email_documento_idx').on(table.documentoId, table.criadoEm),
    uniqueIndex('nfe_envios_email_um_em_andamento_idx').on(table.documentoId).where(sql`${table.status} = 'enviando'`),
    check('nfe_envios_email_tipo_check', sql`${table.tipo} IN ('autorizacao', 'cancelamento')`),
    check('nfe_envios_email_status_check', sql`${table.status} IN ('enviando', 'enviado', 'recusado', 'incerto')`),
    check(
      'nfe_envios_email_destinatario_check',
      sql`char_length(${table.destinatario}) BETWEEN 6 AND 254 AND ${table.destinatario} ~ '^[^[:space:]@]+@[^[:space:]@]+$'`,
    ),
    check(
      'nfe_envios_email_copia_check',
      sql`${table.copia} IS NULL OR (char_length(${table.copia}) BETWEEN 6 AND 254 AND ${table.copia} ~ '^[^[:space:]@]+@[^[:space:]@]+$')`,
    ),
    check('nfe_envios_email_conclusao_check', sql`(${table.status} = 'enviando') = (${table.concluidoEm} IS NULL)`),
  ],
);

// ── Tipos inferidos ──────────────────────────────────────────────────────────
export type FiscalConfiguracao = typeof fiscalConfiguracoes.$inferSelect;
export type NewFiscalConfiguracao = typeof fiscalConfiguracoes.$inferInsert;
export type NfeDocumento = typeof nfeDocumentos.$inferSelect;
export type NfeEvento = typeof nfeEventos.$inferSelect;
export type NfeXmlAutorizado = typeof nfeXmlAutorizados.$inferSelect;
export type NfeXmlEvento = typeof nfeXmlEventos.$inferSelect;
export type NfeEnvioEmail = typeof nfeEnviosEmail.$inferSelect;
