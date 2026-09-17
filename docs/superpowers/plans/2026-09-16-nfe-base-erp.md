# Integração NF-e modelo 55 (Base ERP + Asaas) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Permitir que o operador emita, acompanhe, cancele e reemita NF-e de produto (modelo 55) a partir de uma venda já existente no sistema, usando o Base ERP by Asaas como emissor e a SEFAZ-MG como autorizadora.

**Architecture:** A aplicação continua sendo a fonte de verdade do fluxo comercial. Ao clicar "Emitir NF-e" numa venda, uma Server Action sincroniza sob demanda (lazy) o cliente e os produtos daquela venda para o Base ERP, cria um pedido de venda (`salesOrders`) com `Idempotency-Key` estável e dispara `POST /salesOrders/{id}/invoice` com `type: "55"`. A emissão é assíncrona: o status interno vai para `NFE_PROCESSING` e só muda com o webhook do Base ERP, que valida o header `asaas-access-token`, deduplica por `provider + event_id`, responde 200 e processa via `ctx.waitUntil`.

**Tech Stack:** Next.js 15 (App Router, Server Actions) sobre Cloudflare Workers via `@opennextjs/cloudflare`, Drizzle ORM + Postgres (Supabase via Hyperdrive), Vitest, pnpm, Tailwind v4 + shadcn/Radix.

**Spec:** `public/nfe/nfe_asaas.md`

---

## Global Constraints

Copiados da spec — valem para **todas** as tarefas.

- **Base URL sandbox:** `https://api-sandbox.baseerp.com.br` · **produção:** `https://api.baseerp.com.br` (§5)
- **Autenticação Base ERP:** header `access_token: <API_KEY>` (§7). Nunca `Authorization: Bearer`.
- **Modelo fiscal:** sempre `type: "55"` (NF-e). Nunca `65`/NFC-e neste projeto (§11).
- **Toda chamada ao Base ERP roda no backend.** Nenhuma API Key pode chegar ao browser (§36.3, §36.5).
- **Segredos só via env/`wrangler secret put`.** Nada de chave em `wrangler.jsonc` → `vars` nem em Git (§6, §36.4).
- **Emissão é assíncrona.** HTTP 200 no `POST /invoice` **não** é autorização. Nunca setar `NFE_AUTHORIZED` fora do webhook (§12, §36.10).
- **Webhook valida `asaas-access-token`** contra `BASE_WEBHOOK_TOKEN`; token errado → HTTP 401 (§14).
- **Webhook é at-least-once.** Unicidade obrigatória em `provider + event_id` (§15).
- **Idempotency-Key é estável por venda.** Nunca gerar chave nova em retry do mesmo comando (§10, §25).
- **Retry automático só para 502/503/504/timeout/connection reset.** Nunca para 400/401/404/422. Em 409, consultar estado antes de recriar (§29).
- **Timeout de API:** 10–30s. Usar 30s (§30).
- **Logs nunca contêm** API Key, senha de certificado, token completo (§31).
- **Sandbox primeiro.** Produção só após os 12 cenários do §34 passarem (§33, §36.14).
- **Não inventar endpoints.** Só os sete de `docs.baseerp.com.br` listados no §40 (§36.1, §36.2).
- **Idioma:** código, comentários, mensagens de erro e UI em **português**, seguindo o padrão do repositório.

### Decisões tomadas fora da spec (confirmadas com o usuário)

1. **Gatilho:** botão manual "Emitir NF-e" na venda. Sem emissão automática no faturamento.
2. **Sync de IDs:** lazy — cliente e produto sobem para o Base ERP no momento da primeira emissão que os usa.
3. **Assíncrono:** `ctx.waitUntil` do Worker. Sem Cloudflare Queues, sem Cron.
4. **n8n:** fora. Todo o fluxo fiscal vive na aplicação.

### Regras do projeto que contradizem a spec — a spec perde

- **§18 manda "baixar estoque" na autorização da NF-e. NÃO FAÇA.** O sistema já baixa estoque quando a venda vira `APROVADA` (`app/actions/vendas.ts:621-665`, inserindo em `movimentacoes_estoque` e atualizando `produtos.estoque_atual`). Baixar de novo na NF-e é baixa dupla. Nenhuma tarefa deste plano escreve em `movimentacoes_estoque` ou `produtos.estoque_atual`.
- **§22 sugere criar `customers`, `products`, `sales`, `sale_items`. NÃO CRIE.** Já existem como `clientes`, `produtos`, `vendas`, `venda_itens`. Só `invoices`, `integration_requests` e `webhook_events` são realmente novos — e nascem com nome em português (`notas_fiscais`, `integracao_requisicoes`, `webhook_eventos`), seguindo o padrão do schema.

---

## Contexto do codebase (leia antes da Task 1)

Você provavelmente não conhece este repositório. O essencial:

**Banco.** Drizzle ORM. Schemas em `db/schema/*.ts`, um arquivo por domínio, todos re-exportados em `db/schema/index.ts`. Migrations em `db/migrations/`, geradas por `pnpm db:generate` e aplicadas com `pnpm db:migrate`. O cliente fica em `lib/db/client.ts` e exporta `db` — um Proxy que resolve Hyperdrive no Worker e `DATABASE_URL` local. Sempre importe `{ db } from '@/lib/db/client'`.

**Convenções de schema.** PK `uuid('id').primaryKey().defaultRandom()`. Número visível ao usuário via `integer('numero').generatedByDefaultAsIdentity().unique()`. Dinheiro via `numeric(..., { precision: 15, scale: 2 })` — o Drizzle devolve **string**, nunca number. Timestamps `timestamp(..., { withTimezone: true })`. Enums via `pgEnum`. Toda tabela tem `ativo`, `createdAt`, `updatedAt`.

**Server Actions.** Em `app/actions/*.ts`, com `'use server'` no topo. O padrão de retorno é `{ success: boolean; error?: string; data?: T }` — nunca lançar exceção para a UI. Cada arquivo tem um helper `getAuditActor()` (copie de `app/actions/vendas.ts:29-54`) que lê a sessão via `auth.api.getSession({ headers: await headers() })` e devolve `{ currentUserId, currentUserName, currentUserEmail, ipAddress, userAgent }`, com fallback silencioso.

**Auditoria.** Tabela `audit_logs` (`db/schema/audit-logs.ts`) com `tabela`, `registroId`, `acao`, `dadosAntigos`, `dadosNovos`, `camposAlterados`, mais os campos de quem/quando. Ações fiscais gravam aqui.

**O que já existe e você vai usar.**
- `clientes` (`db/schema/clientes.ts`): tem `tipoPessoa` (`PF`/`PJ`), `nomeRazaoSocial`, `cpfCnpj`, `rgIe`, `cep`, `endereco`, `numero`, `complemento`, `bairro`, `cidade`, `estado`, **`ibge`** (código IBGE do município, já existe — linha 36), `email`, `celular`, `contribuinte`.
- `produtos` (`db/schema/produtos.ts`): tem `codigo`, `descricao`, `unidadeMedida`, `precoVenda` e o bloco fiscal completo — `ncm`, `cest`, `csosn`, `cfop`, `cstPisCofins`, `origem`, `icmsEstadual`, `valorIpi`.
- `vendas` / `vendaItens` (`db/schema/vendas.ts`): cabeçalho com `numero`, `tipo` (`ORCAMENTO`/`PRE_VENDA`/`VENDA`), `status` (`RASCUNHO`/`AGUARDANDO_APROVACAO`/`APROVADA`/`FATURADA`/`CANCELADA`), `clienteId`, `valorTotal`; itens com `produtoId`, `quantidade`, `precoUnitario`, `valorTotalItem`.
- Tela `/nfe` (`app/(app)/nfe/page.tsx`, 189 linhas): **mock**, com `INVOICES_SAMPLE` hardcoded. O layout (busca, filtros, badges de status, chave de acesso) serve; os dados não.
- Permissão da tela **já está cadastrada** no banco: `telas_sistema` id `b1000000-0000-0000-0000-000000000008`, nome `NF-E`, slug `NFE`, rota `/NFE`, módulo `FISCAL`. **Não crie tela nem módulo novo.**

**Testes.** Vitest. `pnpm test`. Config em `vitest.config.ts` — `environment: 'jsdom'` global e alias `@` para a raiz. Testes de código server-side precisam do docblock `// @vitest-environment node` na primeira linha. Hoje só existe `tests/setup.ts`; a estrutura de pastas de teste é criada por este plano.

**Verificação.** `pnpm typecheck` (tsc --noEmit) e `pnpm lint` devem passar limpos ao fim de cada tarefa.

---

## Estrutura de arquivos

**Novos — camada de integração** (isolada, conforme §23; nada de `fetch` em componente ou action):

| Arquivo | Responsabilidade |
|---|---|
| `lib/integrations/env.ts` | Lê env no Worker e no Node, com erro claro se faltar |
| `lib/integrations/base-erp/types.ts` | Tipos de request/response do Base ERP (§36.18) |
| `lib/integrations/base-erp/client.ts` | `baseRequest()`, `BaseErpError`, timeout, retry (§24, §29, §30) |
| `lib/integrations/base-erp/customers.ts` | `sincronizarCliente()` — lazy (§9 Etapa 1) |
| `lib/integrations/base-erp/products.ts` | `sincronizarProduto()` — lazy (§9 Etapa 2) |
| `lib/integrations/base-erp/sales-orders.ts` | `criarPedidoVenda()` com idempotência (§9 Etapa 4, §10) |
| `lib/integrations/base-erp/invoices.ts` | `emitirNfe()`, `cancelarNfe()`, `reemitirNfe()` (§11, §20, §21) |
| `lib/integrations/base-erp/webhook-handler.ts` | Processamento dos eventos fiscais (§18, §19) |

**Novos — dados:**

| Arquivo | Responsabilidade |
|---|---|
| `db/schema/notas-fiscais.ts` | `notasFiscais`, `integracaoRequisicoes`, `webhookEventos` + enums |
| `db/migrations/0006_nfe_base_erp.sql` | Migration gerada (nome exato sai do `db:generate`) |

**Novos — aplicação:**

| Arquivo | Responsabilidade |
|---|---|
| `app/actions/notas-fiscais.ts` | Server Actions: emitir, cancelar, reemitir, listar |
| `app/api/webhooks/base-erp/route.ts` | Endpoint do webhook (§13, §14, §16) |
| `components/nfe/types.ts` | Tipos compartilhados da UI de NF-e |
| `components/nfe/nfe-table.tsx` | Tabela de notas com status real |
| `components/nfe/emitir-nfe-button.tsx` | Botão + modal de emissão, usado na venda |

**Modificados:**

| Arquivo | Mudança |
|---|---|
| `db/schema/index.ts` | `export * from './notas-fiscais'` |
| `db/schema/clientes.ts` | + `baseCustomerId`, `asaasCustomerId` |
| `db/schema/produtos.ts` | + `baseProductId` |
| `db/schema/vendas.ts` | + `baseSalesOrderId` |
| `app/(app)/nfe/page.tsx` | Troca `INVOICES_SAMPLE` por dados reais |
| `components/vendas/venda-table.tsx` | Ação "Emitir NF-e" na linha da venda |
| `.env.example` | Bloco Base ERP + Asaas (sem valores) |

**Testes:**

| Arquivo | Cobre |
|---|---|
| `tests/integrations/base-erp/client.test.ts` | T10, T12 |
| `tests/integrations/base-erp/sales-orders.test.ts` | T03, T04, T11 |
| `tests/integrations/base-erp/invoices.test.ts` | T05 |
| `tests/integrations/base-erp/customers.test.ts` | T01 |
| `tests/integrations/base-erp/products.test.ts` | T02 |
| `tests/api/webhook-base-erp.test.ts` | T06, T07, T09 |
| `tests/integrations/base-erp/webhook-handler.test.ts` | T08 |

---

## Máquina de estados (§17)

```text
DRAFT
  └─→ ORDER_CREATED          (pedido criado no Base ERP)
        └─→ NFE_REQUESTED    (POST /invoice aceito)
              └─→ NFE_PROCESSING   (evento INVOICE_NFE_CREATED)
                    ├─→ NFE_AUTHORIZED   (evento INVOICE_NFE_AUTHORIZED)
                    └─→ NFE_ERROR        (evento INVOICE_NFE_ERROR)

NFE_AUTHORIZED
  └─→ NFE_CANCEL_REQUESTED
        └─→ NFE_CANCELLED

NFE_ERROR
  └─→ NFE_REQUESTED          (reemissão explícita, nunca retry cego — §20)
```

Transições fora deste grafo são rejeitadas com erro, sem exceção (§17).

---

## Task 1: Schema e migration

**Files:**
- Create: `db/schema/notas-fiscais.ts`
- Modify: `db/schema/index.ts` (adicionar export)
- Modify: `db/schema/clientes.ts:44` (após `representanteId`)
- Modify: `db/schema/produtos.ts:72` (após `fornecedorId`)
- Modify: `db/schema/vendas.ts:62` (após `dataCancelamento`)
- Create: `db/migrations/0006_*.sql` (gerada)

**Interfaces:**
- Consumes: nada (primeira tarefa)
- Produces: `notasFiscais`, `integracaoRequisicoes`, `webhookEventos`, `statusNfeEnum`, `modeloNfeEnum` e os tipos `NotaFiscal`, `NewNotaFiscal`, `IntegracaoRequisicao`, `NewIntegracaoRequisicao`, `WebhookEvento`, `NewWebhookEvento`. Colunas novas: `clientes.baseCustomerId` (text), `clientes.asaasCustomerId` (text), `produtos.baseProductId` (text), `vendas.baseSalesOrderId` (text).

- [ ] **Step 1: Criar o schema das três tabelas novas**

Crie `db/schema/notas-fiscais.ts`:

```ts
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
  (t) => ({
    // Uma operação + chave = uma requisição. É isto que impede duplicidade
    // quando a mesma venda é reenviada (§10).
    uniqOperacaoChave: unique('uq_integracao_operacao_chave').on(
      t.provider,
      t.operation,
      t.idempotencyKey,
    ),
  }),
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
  (t) => ({
    // Unicidade exigida pela spec: provider + event_id (§15).
    uniqProviderEvento: unique('uq_webhook_provider_evento').on(
      t.provider,
      t.eventId,
    ),
  }),
);

// ── Tipos inferidos ──────────────────────────────────────────────────────────
export type NotaFiscal = typeof notasFiscais.$inferSelect;
export type NewNotaFiscal = typeof notasFiscais.$inferInsert;
export type IntegracaoRequisicao = typeof integracaoRequisicoes.$inferSelect;
export type NewIntegracaoRequisicao = typeof integracaoRequisicoes.$inferInsert;
export type WebhookEvento = typeof webhookEventos.$inferSelect;
export type NewWebhookEvento = typeof webhookEventos.$inferInsert;
export type StatusNfe = (typeof statusNfeEnum.enumValues)[number];
```

- [ ] **Step 2: Adicionar as colunas de ID externo nas tabelas existentes**

Em `db/schema/clientes.ts`, logo após `representanteId: uuid('representante_id'),` (linha 44):

```ts
  // IDs externos (integrações fiscais/financeiras — ver db/schema/notas-fiscais.ts)
  baseCustomerId: text('base_customer_id'),
  asaasCustomerId: text('asaas_customer_id'),
```

Em `db/schema/produtos.ts`, logo após `fornecedorId: uuid('fornecedor_id'),` (linha 72):

```ts
  // ID externo no Base ERP (sincronização lazy na primeira emissão de NF-e)
  baseProductId: text('base_product_id'),
```

Em `db/schema/vendas.ts`, logo após `dataCancelamento: timestamp('data_cancelamento', { withTimezone: true }),` (linha 62):

```ts
  // Pedido de venda correspondente no Base ERP (criado ao emitir NF-e)
  baseSalesOrderId: text('base_sales_order_id'),
```

`clientes.ts` e `produtos.ts` já importam `text` de `drizzle-orm/pg-core`. `vendas.ts` também. Nenhum import novo é necessário.

- [ ] **Step 3: Exportar o schema novo**

Em `db/schema/index.ts`, adicione ao final da lista:

```ts
export * from './notas-fiscais';
```

- [ ] **Step 4: Gerar a migration**

```bash
pnpm db:generate
```

Confira o SQL gerado em `db/migrations/0006_*.sql`. Ele deve conter, e **somente** conter: `CREATE TYPE` para os três enums, `CREATE TABLE` para `notas_fiscais`, `integracao_requisicoes` e `webhook_eventos`, os dois `UNIQUE` constraints, e três `ALTER TABLE ... ADD COLUMN` (em `clientes`, `produtos`, `vendas`).

**Se o diff propuser DROP de qualquer coisa, pare.** Isso significa drift entre o schema em código e o banco. Migrations 0000–0002 estão marcadas como aplicadas em produção e há uma camada antiga de triggers fora do versionamento — um DROP aqui apaga coisa que ninguém rastreia.

- [ ] **Step 5: Aplicar a migration e verificar**

```bash
pnpm db:migrate
```

Verifique que as tabelas existem:

```bash
pnpm db:studio
```

Esperado: `notas_fiscais`, `integracao_requisicoes` e `webhook_eventos` na lista, e a coluna `base_customer_id` visível em `clientes`.

- [ ] **Step 6: Typecheck**

```bash
pnpm typecheck
```

Esperado: sem erros.

- [ ] **Step 7: Commit**

```bash
git add db/schema/ db/migrations/
git commit -m "feat(nfe): schema de notas fiscais, requisicoes de integracao e eventos de webhook

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

## Task 2: Cliente HTTP do Base ERP

**Files:**
- Create: `lib/integrations/env.ts`
- Create: `lib/integrations/base-erp/types.ts`
- Create: `lib/integrations/base-erp/client.ts`
- Modify: `.env.example`
- Test: `tests/integrations/base-erp/client.test.ts`

**Interfaces:**
- Consumes: nada da Task 1 (camada independente)
- Produces:
  - `getIntegrationEnv(): { baseErpUrl: string; baseErpApiKey: string; baseWebhookToken: string; asaasUrl: string; asaasApiKey: string | null }`
  - `class BaseErpError extends Error { status: number; body: unknown; }`
  - `baseRequest<T>(path: string, options?: BaseRequestOptions): Promise<{ data: T; status: number; durationMs: number }>` onde `BaseRequestOptions = RequestInit & { idempotencyKey?: string; correlationId?: string }`

- [ ] **Step 1: Escrever o teste que falha**

Crie `tests/integrations/base-erp/client.test.ts`:

```ts
// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { baseRequest, BaseErpError } from '@/lib/integrations/base-erp/client';

const ENV_FAKE = {
  BASE_ERP_BASE_URL: 'https://api-sandbox.baseerp.com.br',
  BASE_ERP_API_KEY: 'chave-de-teste',
  BASE_WEBHOOK_TOKEN: 'token-de-teste',
};

describe('baseRequest', () => {
  beforeEach(() => {
    Object.assign(process.env, ENV_FAKE);
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('envia a API key no header access_token', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 1 }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await baseRequest('/api/v1/salesOrders');

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api-sandbox.baseerp.com.br/api/v1/salesOrders');
    expect((init.headers as Record<string, string>)['access_token']).toBe(
      'chave-de-teste',
    );
    // Nunca Bearer — a spec é explícita (§7)
    expect(init.headers).not.toHaveProperty('Authorization');
  });

  it('inclui Idempotency-Key quando fornecida', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 1 }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await baseRequest('/api/v1/salesOrders', {
      method: 'POST',
      idempotencyKey: '550e8400-e29b-41d4-a716-446655440000',
    });

    const [, init] = fetchMock.mock.calls[0];
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe(
      '550e8400-e29b-41d4-a716-446655440000',
    );
  });

  // T10 do §34
  it('lança BaseErpError com status 401 quando a credencial é inválida', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('Unauthorized', { status: 401 })),
    );

    await expect(baseRequest('/api/v1/salesOrders')).rejects.toBeInstanceOf(
      BaseErpError,
    );
    await expect(baseRequest('/api/v1/salesOrders')).rejects.toMatchObject({
      status: 401,
    });
  });

  it('NÃO faz retry em 400 (erro de payload, não transitório)', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ errors: ['NCM inválido'] }), {
          status: 400,
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    await expect(baseRequest('/api/v1/products')).rejects.toBeInstanceOf(
      BaseErpError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // T12 do §34
  it('faz retry em 503 e devolve o sucesso da segunda tentativa', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 42 }), { status: 200 }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const result = await baseRequest<{ id: number }>('/api/v1/salesOrders');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.data).toEqual({ id: 42 });
  });

  it('desiste após 3 tentativas em falha persistente', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('', { status: 502 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(baseRequest('/api/v1/salesOrders')).rejects.toBeInstanceOf(
      BaseErpError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('não vaza a API key na mensagem de erro', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('Unauthorized', { status: 401 })),
    );

    try {
      await baseRequest('/api/v1/salesOrders');
      expect.unreachable('deveria ter lançado');
    } catch (err) {
      expect(String((err as Error).message)).not.toContain('chave-de-teste');
    }
  });
});
```

- [ ] **Step 2: Rodar o teste e confirmar que falha**

```bash
pnpm test tests/integrations/base-erp/client.test.ts
```

Esperado: FAIL — `Failed to resolve import "@/lib/integrations/base-erp/client"`.

- [ ] **Step 3: Implementar o leitor de env**

Crie `lib/integrations/env.ts`. O padrão de leitura do contexto Cloudflare é o mesmo de `lib/db/client.ts:11-23` — não invente outro:

```ts
/**
 * Leitura de variáveis de ambiente que funciona nos dois runtimes:
 * - Cloudflare Workers (via OpenNext): os secrets vivem no env do contexto,
 *   exposto em globalThis[Symbol.for('__cloudflare-context__')].
 * - Node.js local: process.env, alimentado pelo .env.
 *
 * Mesma estratégia usada em lib/db/client.ts para o Hyperdrive.
 */
function readEnv(key: string): string | undefined {
  try {
    const cfCtx = (globalThis as any)[Symbol.for('__cloudflare-context__')];
    const fromWorker = cfCtx?.env?.[key];
    if (typeof fromWorker === 'string' && fromWorker.length > 0) {
      return fromWorker;
    }
  } catch {
    // Não estamos no Cloudflare Workers — cai no process.env
  }
  const fromNode = process.env[key];
  return fromNode && fromNode.length > 0 ? fromNode : undefined;
}

function requireEnv(key: string): string {
  const value = readEnv(key);
  if (!value) {
    throw new Error(
      `Variável de ambiente ${key} não configurada. ` +
        `Local: defina no .env. Produção: wrangler secret put ${key}.`,
    );
  }
  return value;
}

export interface IntegrationEnv {
  baseErpUrl: string;
  baseErpApiKey: string;
  baseWebhookToken: string;
  asaasUrl: string;
  asaasApiKey: string | null;
}

export function getIntegrationEnv(): IntegrationEnv {
  return {
    baseErpUrl: requireEnv('BASE_ERP_BASE_URL').replace(/\/$/, ''),
    baseErpApiKey: requireEnv('BASE_ERP_API_KEY'),
    baseWebhookToken: requireEnv('BASE_WEBHOOK_TOKEN'),
    // Asaas é opcional: a emissão de NF-e não depende de cobrança (§9 Etapa 3).
    asaasUrl: (readEnv('ASAAS_BASE_URL') ?? 'https://api-sandbox.asaas.com')
      .replace(/\/$/, ''),
    asaasApiKey: readEnv('ASAAS_API_KEY') ?? null,
  };
}
```

Nenhum helper de mascaramento aqui: este plano nunca loga um segredo, então uma função `mascarar()` seria código morto. Se algum dia um log precisar citar credencial, ela nasce junto com esse log.

- [ ] **Step 4: Implementar os tipos do Base ERP**

Crie `lib/integrations/base-erp/types.ts`. Só campos que a spec documenta — §36.1 proíbe inventar:

```ts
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
```

- [ ] **Step 5: Implementar o cliente HTTP**

Crie `lib/integrations/base-erp/client.ts`:

```ts
import { getIntegrationEnv } from '@/lib/integrations/env';

/** Timeout de 30s — teto da faixa sugerida de 10 a 30s (§30). */
const TIMEOUT_MS = 30_000;

/** Máximo de tentativas incluindo a primeira. */
const MAX_TENTATIVAS = 3;

/** Só falhas técnicas transitórias entram em retry (§29). */
const STATUS_RETRIAVEIS = new Set([502, 503, 504]);

export class BaseErpError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: unknown,
    message: string,
  ) {
    super(message);
    this.name = 'BaseErpError';
  }

  /** 409 pode indicar idempotência em processamento (§10). */
  get isConflito(): boolean {
    return this.status === 409;
  }
}

export interface BaseRequestOptions extends Omit<RequestInit, 'signal'> {
  /** Chave estável, criada e persistida antes da 1ª tentativa (§10, §25). */
  idempotencyKey?: string;
  correlationId?: string;
}

export interface BaseRequestResult<T> {
  data: T;
  status: number;
  durationMs: number;
}

function parseBody(texto: string): unknown {
  if (!texto) return null;
  try {
    return JSON.parse(texto);
  } catch {
    return texto;
  }
}

async function esperar(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executa uma chamada ao Base ERP.
 *
 * Retry apenas em 502/503/504 e falha de rede/timeout, com backoff
 * exponencial. Nunca em 400/401/404/422 — esses indicam payload, credencial,
 * recurso inexistente ou validação, e repetir não resolve (§29).
 *
 * A Idempotency-Key, quando passada, é repetida IGUAL em todas as tentativas.
 * Gerar uma chave nova no retry recria o pedido no Base ERP (§25).
 */
export async function baseRequest<T = unknown>(
  path: string,
  options: BaseRequestOptions = {},
): Promise<BaseRequestResult<T>> {
  const { baseErpUrl, baseErpApiKey } = getIntegrationEnv();
  const { idempotencyKey, correlationId, headers, ...rest } = options;

  const url = `${baseErpUrl}${path}`;
  const headersFinais: Record<string, string> = {
    'Content-Type': 'application/json',
    access_token: baseErpApiKey,
    'User-Agent': 'TIinformatica/1.0',
    ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    ...(correlationId ? { 'X-Correlation-Id': correlationId } : {}),
    ...((headers as Record<string, string>) ?? {}),
  };

  const inicio = Date.now();
  let ultimoErro: unknown = null;

  for (let tentativa = 1; tentativa <= MAX_TENTATIVAS; tentativa++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        ...rest,
        headers: headersFinais,
        signal: controller.signal,
      });
      clearTimeout(timer);

      const texto = await response.text();
      const data = parseBody(texto);
      const durationMs = Date.now() - inicio;

      if (response.ok) {
        return { data: data as T, status: response.status, durationMs };
      }

      // Erro não retriável: falha na hora.
      if (!STATUS_RETRIAVEIS.has(response.status)) {
        throw new BaseErpError(
          response.status,
          data,
          `Base ERP respondeu ${response.status} em ${path}`,
        );
      }

      // Retriável: guarda e tenta de novo, se ainda houver tentativa.
      ultimoErro = new BaseErpError(
        response.status,
        data,
        `Base ERP respondeu ${response.status} em ${path}`,
      );
    } catch (err) {
      clearTimeout(timer);

      // BaseErpError não retriável sobe direto.
      if (err instanceof BaseErpError && !STATUS_RETRIAVEIS.has(err.status)) {
        throw err;
      }
      // Timeout / connection reset entram no retry (§29).
      ultimoErro = err;
    }

    if (tentativa < MAX_TENTATIVAS) {
      await esperar(2 ** (tentativa - 1) * 500); // 500ms, 1000ms
    }
  }

  if (ultimoErro instanceof BaseErpError) throw ultimoErro;
  throw new BaseErpError(
    0,
    null,
    `Falha de rede ao chamar ${path}: ${
      ultimoErro instanceof Error ? ultimoErro.message : 'desconhecida'
    }`,
  );
}
```

Repare no que a mensagem de erro **não** contém: a API Key. `path` e status são suficientes para diagnosticar (§31).

- [ ] **Step 6: Rodar o teste e confirmar que passa**

```bash
pnpm test tests/integrations/base-erp/client.test.ts
```

Esperado: 7 passing.

- [ ] **Step 7: Documentar as variáveis de ambiente**

Adicione ao final de `.env.example` (sem valores reais — §36.4):

```bash
# ── Base ERP by Asaas (emissão de NF-e modelo 55) ─────────────────────────────
# Sandbox: https://api-sandbox.baseerp.com.br | Produção: https://api.baseerp.com.br
# Sandbox e produção usam chaves DIFERENTES. Nunca troque uma pela outra.
BASE_ERP_BASE_URL="https://api-sandbox.baseerp.com.br"
BASE_ERP_API_KEY=""
# Token forte gerado por você, configurado como authToken do webhook no Base ERP.
# Gere com: openssl rand -hex 32
BASE_WEBHOOK_TOKEN=""
BASE_WEBHOOK_URL="http://localhost:3000/api/webhooks/base-erp"

# ── Asaas (cobranças — opcional, não necessário para emitir NF-e) ─────────────
ASAAS_BASE_URL="https://api-sandbox.asaas.com"
ASAAS_API_KEY=""
```

- [ ] **Step 8: Typecheck e lint**

```bash
pnpm typecheck && pnpm lint
```

Esperado: ambos limpos.

- [ ] **Step 9: Commit**

```bash
git add lib/integrations/ tests/integrations/ .env.example
git commit -m "feat(nfe): cliente HTTP do Base ERP com timeout, retry seletivo e idempotencia

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

## Task 3: Sincronização lazy de clientes e produtos

**Files:**
- Create: `lib/integrations/base-erp/customers.ts`
- Create: `lib/integrations/base-erp/products.ts`
- Test: `tests/integrations/base-erp/customers.test.ts`
- Test: `tests/integrations/base-erp/products.test.ts`

**Interfaces:**
- Consumes: `baseRequest`, `BaseErpError` (Task 2); `clientes`, `produtos` com as colunas novas (Task 1)
- Produces:
  - `sincronizarCliente(clienteId: string): Promise<string>` — devolve `baseCustomerId`
  - `sincronizarProduto(produtoId: string): Promise<string>` — devolve `baseProductId`
  - `ProdutoSemNcmError` e `ClienteSemCpfCnpjError`, ambas `extends Error`

Ambas são idempotentes: se o ID externo já está gravado, retornam sem chamar a API.

- [ ] **Step 1: Escrever o teste de clientes que falha**

Crie `tests/integrations/base-erp/customers.test.ts`:

```ts
// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const selectMock = vi.fn();
const updateMock = vi.fn();

vi.mock('@/lib/db/client', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({ limit: () => selectMock() }),
      }),
    }),
    update: () => ({
      set: () => ({ where: () => updateMock() }),
    }),
  },
}));

import {
  sincronizarCliente,
  ClienteSemCpfCnpjError,
} from '@/lib/integrations/base-erp/customers';

const CLIENTE_BASE = {
  id: 'c1111111-1111-1111-1111-111111111111',
  codigo: 42,
  nomeRazaoSocial: 'TechSul Soluções em TI Ltda',
  cpfCnpj: '14.285.901/0001-44',
  email: 'contato@techsul.com.br',
  celular: '(34) 99999-9999',
  baseCustomerId: null as string | null,
};

describe('sincronizarCliente', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    Object.assign(process.env, {
      BASE_ERP_BASE_URL: 'https://api-sandbox.baseerp.com.br',
      BASE_ERP_API_KEY: 'chave-de-teste',
      BASE_WEBHOOK_TOKEN: 'token-de-teste',
    });
    updateMock.mockResolvedValue(undefined);
  });

  // T01 do §34
  it('cria o cliente no Base ERP e devolve o id', async () => {
    selectMock.mockResolvedValue([CLIENTE_BASE]);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 109988777 }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const baseId = await sincronizarCliente(CLIENTE_BASE.id);

    expect(baseId).toBe('109988777');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.name).toBe('TechSul Soluções em TI Ltda');
    // CPF/CNPJ vai sem máscara para a API
    expect(body.cpfCnpj).toBe('14285901000144');
    expect(body.externalReference).toBe('CLIENTE-42');
    expect(updateMock).toHaveBeenCalledTimes(1);
  });

  it('não chama a API quando o cliente já tem baseCustomerId', async () => {
    selectMock.mockResolvedValue([
      { ...CLIENTE_BASE, baseCustomerId: '109988777' },
    ]);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const baseId = await sincronizarCliente(CLIENTE_BASE.id);

    expect(baseId).toBe('109988777');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('recusa cliente sem CPF/CNPJ antes de chamar a API', async () => {
    selectMock.mockResolvedValue([{ ...CLIENTE_BASE, cpfCnpj: null }]);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(sincronizarCliente(CLIENTE_BASE.id)).rejects.toBeInstanceOf(
      ClienteSemCpfCnpjError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('erra de forma clara quando o cliente não existe', async () => {
    selectMock.mockResolvedValue([]);

    await expect(sincronizarCliente(CLIENTE_BASE.id)).rejects.toThrow(
      /não encontrado/i,
    );
  });
});
```

- [ ] **Step 2: Rodar e confirmar que falha**

```bash
pnpm test tests/integrations/base-erp/customers.test.ts
```

Esperado: FAIL — módulo não resolve.

- [ ] **Step 3: Implementar a sincronização de clientes**

Crie `lib/integrations/base-erp/customers.ts`:

```ts
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { clientes } from '@/db/schema/clientes';
import { baseRequest } from './client';
import type { BaseCustomerInput, BaseEntityResponse } from './types';

export class ClienteSemCpfCnpjError extends Error {
  constructor(nome: string) {
    super(
      `Cliente "${nome}" está sem CPF/CNPJ. ` +
        `A SEFAZ exige o documento do destinatário para emitir NF-e.`,
    );
    this.name = 'ClienteSemCpfCnpjError';
  }
}

/** Remove pontuação: a API espera só dígitos. */
function apenasDigitos(valor: string): string {
  return valor.replace(/\D/g, '');
}

/**
 * Garante que o cliente existe no Base ERP e devolve o id externo.
 *
 * Estratégia lazy: só sobe para o Base ERP no momento em que uma NF-e
 * precisa dele. Se o id já está gravado, não há chamada de rede.
 */
export async function sincronizarCliente(clienteId: string): Promise<string> {
  const [cliente] = await db
    .select()
    .from(clientes)
    .where(eq(clientes.id, clienteId))
    .limit(1);

  if (!cliente) {
    throw new Error(`Cliente ${clienteId} não encontrado.`);
  }

  if (cliente.baseCustomerId) {
    return cliente.baseCustomerId;
  }

  if (!cliente.cpfCnpj) {
    throw new ClienteSemCpfCnpjError(cliente.nomeRazaoSocial);
  }

  const payload: BaseCustomerInput = {
    name: cliente.nomeRazaoSocial,
    cpfCnpj: apenasDigitos(cliente.cpfCnpj),
    externalReference: `CLIENTE-${cliente.codigo}`,
    ...(cliente.email ? { email: cliente.email } : {}),
    ...(cliente.celular
      ? { mobilePhone: apenasDigitos(cliente.celular) }
      : {}),
  };

  const { data } = await baseRequest<BaseEntityResponse>(
    '/api/v1/customers',
    { method: 'POST', body: JSON.stringify(payload) },
  );

  const baseCustomerId = String(data.id);

  await db
    .update(clientes)
    .set({ baseCustomerId, updatedAt: new Date() })
    .where(eq(clientes.id, clienteId));

  return baseCustomerId;
}
```

- [ ] **Step 4: Rodar e confirmar que passa**

```bash
pnpm test tests/integrations/base-erp/customers.test.ts
```

Esperado: 4 passing.

- [ ] **Step 5: Escrever o teste de produtos que falha**

Crie `tests/integrations/base-erp/products.test.ts`:

```ts
// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const selectMock = vi.fn();
const updateMock = vi.fn();

vi.mock('@/lib/db/client', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({ limit: () => selectMock() }),
      }),
    }),
    update: () => ({
      set: () => ({ where: () => updateMock() }),
    }),
  },
}));

import {
  sincronizarProduto,
  ProdutoSemNcmError,
} from '@/lib/integrations/base-erp/products';

const PRODUTO_BASE = {
  id: 'p1111111-1111-1111-1111-111111111111',
  codigo: 7,
  descricao: 'Notebook Dell Inspiron 15',
  unidadeMedida: 'UND',
  precoVenda: '3450.00',
  ncm: '84713012',
  baseProductId: null as string | null,
};

describe('sincronizarProduto', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    Object.assign(process.env, {
      BASE_ERP_BASE_URL: 'https://api-sandbox.baseerp.com.br',
      BASE_ERP_API_KEY: 'chave-de-teste',
      BASE_WEBHOOK_TOKEN: 'token-de-teste',
    });
    updateMock.mockResolvedValue(undefined);
  });

  // T02 do §34
  it('cria o produto com NCM e devolve o id', async () => {
    selectMock.mockResolvedValue([PRODUTO_BASE]);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 1234567890 }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const baseId = await sincronizarProduto(PRODUTO_BASE.id);

    expect(baseId).toBe('1234567890');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.ncm).toBe('84713012');
    expect(body.code).toBe('PROD-7');
    expect(body.unit).toBe('UND');
    // numeric do Drizzle vem como string; a API espera number
    expect(body.salePrice).toBe(3450);
  });

  it('não chama a API quando o produto já tem baseProductId', async () => {
    selectMock.mockResolvedValue([
      { ...PRODUTO_BASE, baseProductId: '1234567890' },
    ]);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await sincronizarProduto(PRODUTO_BASE.id);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('recusa produto sem NCM antes de chamar a API', async () => {
    selectMock.mockResolvedValue([{ ...PRODUTO_BASE, ncm: null }]);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(sincronizarProduto(PRODUTO_BASE.id)).rejects.toBeInstanceOf(
      ProdutoSemNcmError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('recusa NCM que não tem 8 dígitos', async () => {
    selectMock.mockResolvedValue([{ ...PRODUTO_BASE, ncm: '8471' }]);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(sincronizarProduto(PRODUTO_BASE.id)).rejects.toBeInstanceOf(
      ProdutoSemNcmError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('recusa NCM fictício 00000000', async () => {
    selectMock.mockResolvedValue([{ ...PRODUTO_BASE, ncm: '00000000' }]);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(sincronizarProduto(PRODUTO_BASE.id)).rejects.toBeInstanceOf(
      ProdutoSemNcmError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 6: Rodar e confirmar que falha**

```bash
pnpm test tests/integrations/base-erp/products.test.ts
```

Esperado: FAIL — módulo não resolve.

- [ ] **Step 7: Implementar a sincronização de produtos**

Crie `lib/integrations/base-erp/products.ts`:

```ts
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { produtos } from '@/db/schema/produtos';
import { baseRequest } from './client';
import type { BaseProductInput, BaseEntityResponse } from './types';

export class ProdutoSemNcmError extends Error {
  constructor(descricao: string, motivo: string) {
    super(`Produto "${descricao}": ${motivo}`);
    this.name = 'ProdutoSemNcmError';
  }
}

/**
 * Valida o NCM antes de subir o produto.
 *
 * O §9 Etapa 2 é explícito: "Não usar NCM fictício em produção". Um NCM errado
 * não é rejeitado pelo Base ERP — ele é rejeitado pela SEFAZ, depois, de forma
 * assíncrona, quando a nota já foi solicitada. Barrar aqui transforma um erro
 * fiscal tardio em uma mensagem imediata na tela.
 */
function validarNcm(ncm: string | null, descricao: string): string {
  if (!ncm) {
    throw new ProdutoSemNcmError(
      descricao,
      'NCM não preenchido. Cadastre o NCM correto antes de emitir NF-e.',
    );
  }
  const limpo = ncm.replace(/\D/g, '');
  if (limpo.length !== 8) {
    throw new ProdutoSemNcmError(
      descricao,
      `NCM "${ncm}" é inválido — precisa ter 8 dígitos.`,
    );
  }
  if (limpo === '00000000') {
    throw new ProdutoSemNcmError(
      descricao,
      'NCM 00000000 é fictício e não pode ser usado em nota real.',
    );
  }
  return limpo;
}

/**
 * Garante que o produto existe no Base ERP e devolve o id externo.
 * Lazy, igual a sincronizarCliente.
 */
export async function sincronizarProduto(produtoId: string): Promise<string> {
  const [produto] = await db
    .select()
    .from(produtos)
    .where(eq(produtos.id, produtoId))
    .limit(1);

  if (!produto) {
    throw new Error(`Produto ${produtoId} não encontrado.`);
  }

  if (produto.baseProductId) {
    return produto.baseProductId;
  }

  const ncm = validarNcm(produto.ncm, produto.descricao);

  const payload: BaseProductInput = {
    name: produto.descricao,
    code: `PROD-${produto.codigo}`,
    ncm,
    unit: produto.unidadeMedida,
    // numeric do Drizzle chega como string — a API espera número.
    salePrice: Number(produto.precoVenda ?? '0'),
    externalReference: `PRODUTO-${produto.codigo}`,
  };

  const { data } = await baseRequest<BaseEntityResponse>('/api/v1/products', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

  const baseProductId = String(data.id);

  await db
    .update(produtos)
    .set({ baseProductId, updatedAt: new Date() })
    .where(eq(produtos.id, produtoId));

  return baseProductId;
}
```

- [ ] **Step 8: Rodar e confirmar que passa**

```bash
pnpm test tests/integrations/base-erp/products.test.ts
```

Esperado: 5 passing.

- [ ] **Step 9: Typecheck, lint e commit**

```bash
pnpm typecheck && pnpm lint
git add lib/integrations/base-erp/customers.ts lib/integrations/base-erp/products.ts tests/integrations/base-erp/
git commit -m "feat(nfe): sincronizacao lazy de clientes e produtos com o Base ERP

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

## Task 4: Pedido de venda com idempotência

**Files:**
- Create: `lib/integrations/base-erp/sales-orders.ts`
- Test: `tests/integrations/base-erp/sales-orders.test.ts`

**Interfaces:**
- Consumes: `baseRequest`, `BaseErpError` (Task 2); `sincronizarCliente`, `sincronizarProduto` (Task 3); `integracaoRequisicoes` (Task 1)
- Produces:
  - `obterOuCriarIdempotencyKey(operation: string, entityId: string): Promise<{ chave: string; jaExecutada: boolean; responseAnterior: unknown }>`
  - `criarPedidoVenda(vendaId: string): Promise<string>` — devolve `baseSalesOrderId`
  - `VendaSemItensError extends Error`

- [ ] **Step 1: Escrever o teste que falha**

Crie `tests/integrations/base-erp/sales-orders.test.ts`:

```ts
// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const vendaSelectMock = vi.fn();
const itensSelectMock = vi.fn();
const reqSelectMock = vi.fn();
const insertMock = vi.fn();
const updateMock = vi.fn();

/**
 * O mock distingue as consultas pelo método TERMINAL da cadeia, não pelo nome
 * interno da tabela — `tabela._.name` depende de detalhe interno do Drizzle e
 * quebra em upgrade.
 *
 * criarPedidoVenda consulta nesta ordem:
 *   1. vendas                 → .where().limit(1)   (1ª chamada a limit)
 *   2. venda_itens            → .where().orderBy()  (única que usa orderBy)
 *   3. integracao_requisicoes → .where().limit(1)   (2ª chamada a limit)
 */
let chamadasLimit = 0;

vi.mock('@/lib/db/client', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () => {
            chamadasLimit += 1;
            return chamadasLimit === 1 ? vendaSelectMock() : reqSelectMock();
          },
          orderBy: () => itensSelectMock(),
        }),
      }),
    }),
    insert: () => ({
      values: () => ({ returning: () => insertMock() }),
    }),
    update: () => ({ set: () => ({ where: () => updateMock() }) }),
  },
}));

vi.mock('@/lib/integrations/base-erp/customers', () => ({
  sincronizarCliente: vi.fn().mockResolvedValue('109988777'),
}));

vi.mock('@/lib/integrations/base-erp/products', () => ({
  sincronizarProduto: vi.fn().mockResolvedValue('1234567890'),
}));

import {
  criarPedidoVenda,
  VendaSemItensError,
} from '@/lib/integrations/base-erp/sales-orders';

const VENDA = {
  id: 'v1111111-1111-1111-1111-111111111111',
  numero: 1,
  clienteId: 'c1111111-1111-1111-1111-111111111111',
  clienteNome: 'TechSul Soluções em TI Ltda',
  valorTotal: '3450.00',
  status: 'APROVADA',
  baseSalesOrderId: null as string | null,
};

const ITENS = [
  {
    produtoId: 'p1111111-1111-1111-1111-111111111111',
    quantidade: '1.000',
    precoUnitario: '3450.00',
  },
];

describe('criarPedidoVenda', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    chamadasLimit = 0;
    Object.assign(process.env, {
      BASE_ERP_BASE_URL: 'https://api-sandbox.baseerp.com.br',
      BASE_ERP_API_KEY: 'chave-de-teste',
      BASE_WEBHOOK_TOKEN: 'token-de-teste',
    });
    vendaSelectMock.mockResolvedValue([VENDA]);
    itensSelectMock.mockResolvedValue(ITENS);
    reqSelectMock.mockResolvedValue([]);
    insertMock.mockResolvedValue([
      { idempotencyKey: '550e8400-e29b-41d4-a716-446655440000' },
    ]);
    updateMock.mockResolvedValue(undefined);
  });

  // T03 do §34
  it('cria o pedido com os itens e devolve o salesOrderId', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 10040055 }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const salesOrderId = await criarPedidoVenda(VENDA.id);

    expect(salesOrderId).toBe('10040055');
    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body);
    expect(body.customerId).toBe(109988777);
    expect(body.externalReference).toBe('VENDA-000001');
    expect(body.typeOfShipping).toBe('SEM_FRETE');
    expect(body.orderItems).toEqual([
      { productId: 1234567890, unitPrice: 3450, quantity: 1 },
    ]);
    // Idempotency-Key precisa ir no header (§10)
    expect(init.headers['Idempotency-Key']).toBe(
      '550e8400-e29b-41d4-a716-446655440000',
    );
  });

  // T04 do §34
  it('não recria o pedido quando a venda já tem baseSalesOrderId', async () => {
    vendaSelectMock.mockResolvedValue([
      { ...VENDA, baseSalesOrderId: '10040055' },
    ]);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const salesOrderId = await criarPedidoVenda(VENDA.id);

    expect(salesOrderId).toBe('10040055');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // T11 do §34
  it('recusa venda sem itens antes de chamar a API', async () => {
    itensSelectMock.mockResolvedValue([]);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(criarPedidoVenda(VENDA.id)).rejects.toBeInstanceOf(
      VendaSemItensError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reusa a chave de idempotência já persistida em vez de gerar outra', async () => {
    reqSelectMock.mockResolvedValue([
      {
        idempotencyKey: 'chave-ja-persistida',
        status: 'PENDING',
        responsePayload: null,
      },
    ]);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 10040055 }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await criarPedidoVenda(VENDA.id);

    expect(fetchMock.mock.calls[0][1].headers['Idempotency-Key']).toBe(
      'chave-ja-persistida',
    );
    // Não gravou chave nova
    expect(insertMock).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Rodar e confirmar que falha**

```bash
pnpm test tests/integrations/base-erp/sales-orders.test.ts
```

Esperado: FAIL — módulo não resolve.

- [ ] **Step 3: Implementar o pedido de venda**

Crie `lib/integrations/base-erp/sales-orders.ts`:

```ts
import { and, eq, asc } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { vendas, vendaItens } from '@/db/schema/vendas';
import { integracaoRequisicoes } from '@/db/schema/notas-fiscais';
import { baseRequest, BaseErpError } from './client';
import { sincronizarCliente } from './customers';
import { sincronizarProduto } from './products';
import type {
  BaseSalesOrderInput,
  BaseSalesOrderItemInput,
  BaseEntityResponse,
} from './types';

const OPERACAO_PEDIDO = 'createSalesOrder';

export class VendaSemItensError extends Error {
  constructor(numero: number) {
    super(
      `Venda ${numero} não tem itens. ` +
        `A NF-e precisa de pelo menos um produto válido no pedido.`,
    );
    this.name = 'VendaSemItensError';
  }
}

export interface ChaveIdempotencia {
  chave: string;
  jaExecutada: boolean;
  responseAnterior: unknown;
}

/**
 * Devolve a chave de idempotência da operação, criando-a apenas na primeira vez.
 *
 * Este é o ponto crítico do §10 e do "Atenção" do §25: a chave é criada UMA vez
 * e persistida ANTES da primeira tentativa. Um retry do mesmo comando reencontra
 * a chave aqui e reenvia a mesma — gerar uma nova recriaria o pedido no Base ERP.
 */
export async function obterOuCriarIdempotencyKey(
  operation: string,
  entityId: string,
): Promise<ChaveIdempotencia> {
  const existente = await db
    .select()
    .from(integracaoRequisicoes)
    .where(
      and(
        eq(integracaoRequisicoes.operation, operation),
        eq(integracaoRequisicoes.entityId, entityId),
      ),
    )
    .limit(1);

  if (existente.length > 0) {
    const registro = existente[0];
    return {
      chave: registro.idempotencyKey,
      jaExecutada: registro.status === 'SUCCESS',
      responseAnterior: registro.responsePayload,
    };
  }

  const chave = crypto.randomUUID();
  await db
    .insert(integracaoRequisicoes)
    .values({
      provider: 'BASE_ERP',
      operation,
      idempotencyKey: chave,
      entityId,
      status: 'PENDING',
    })
    .returning();

  return { chave, jaExecutada: false, responseAnterior: null };
}

async function registrarResultado(
  operation: string,
  entityId: string,
  dados: {
    requestPayload?: unknown;
    responsePayload?: unknown;
    httpStatus?: number;
    status: 'SUCCESS' | 'ERROR';
    durationMs?: number;
  },
): Promise<void> {
  await db
    .update(integracaoRequisicoes)
    .set({ ...dados, updatedAt: new Date() })
    .where(
      and(
        eq(integracaoRequisicoes.operation, operation),
        eq(integracaoRequisicoes.entityId, entityId),
      ),
    );
}

/**
 * Cria o pedido de venda no Base ERP a partir de uma venda interna.
 *
 * Sincroniza cliente e produtos sob demanda antes de montar o payload, porque
 * o pedido exige os IDs do Base, não os nossos.
 */
export async function criarPedidoVenda(vendaId: string): Promise<string> {
  const [venda] = await db
    .select()
    .from(vendas)
    .where(eq(vendas.id, vendaId))
    .limit(1);

  if (!venda) {
    throw new Error(`Venda ${vendaId} não encontrada.`);
  }

  // Já existe pedido: nada a fazer. Idempotência no nível do domínio.
  if (venda.baseSalesOrderId) {
    return venda.baseSalesOrderId;
  }

  if (!venda.clienteId) {
    throw new Error(
      `Venda ${venda.numero} não tem cliente vinculado. ` +
        `A NF-e exige um destinatário.`,
    );
  }

  const itens = await db
    .select()
    .from(vendaItens)
    .where(eq(vendaItens.vendaId, vendaId))
    .orderBy(asc(vendaItens.ordem));

  if (itens.length === 0) {
    throw new VendaSemItensError(venda.numero);
  }

  const customerId = await sincronizarCliente(venda.clienteId);

  const orderItems: BaseSalesOrderItemInput[] = [];
  for (const item of itens) {
    const productId = await sincronizarProduto(item.produtoId);
    orderItems.push({
      productId: Number(productId),
      unitPrice: Number(item.precoUnitario),
      quantity: Number(item.quantidade),
    });
  }

  const { chave, jaExecutada, responseAnterior } =
    await obterOuCriarIdempotencyKey(OPERACAO_PEDIDO, vendaId);

  // A operação já rodou com sucesso antes: reaproveita o id sem nova chamada.
  if (jaExecutada && responseAnterior) {
    const anterior = responseAnterior as BaseEntityResponse;
    return String(anterior.id);
  }

  const payload: BaseSalesOrderInput = {
    number: venda.numero,
    issueDate: new Date().toISOString().slice(0, 10),
    customerId: Number(customerId),
    externalReference: `VENDA-${String(venda.numero).padStart(6, '0')}`,
    // Venda de balcão/retirada é o caso padrão desta operação. Frete com
    // transportadora exige campos que não estão no cadastro hoje.
    typeOfShipping: 'SEM_FRETE',
    orderItems,
  };

  try {
    const { data, status, durationMs } = await baseRequest<BaseEntityResponse>(
      '/api/v1/salesOrders',
      {
        method: 'POST',
        body: JSON.stringify(payload),
        idempotencyKey: chave,
      },
    );

    const baseSalesOrderId = String(data.id);

    await registrarResultado(OPERACAO_PEDIDO, vendaId, {
      requestPayload: payload,
      responsePayload: data,
      httpStatus: status,
      status: 'SUCCESS',
      durationMs,
    });

    await db
      .update(vendas)
      .set({ baseSalesOrderId, updatedAt: new Date() })
      .where(eq(vendas.id, vendaId));

    return baseSalesOrderId;
  } catch (err) {
    await registrarResultado(OPERACAO_PEDIDO, vendaId, {
      requestPayload: payload,
      responsePayload:
        err instanceof BaseErpError ? (err.body as object) : String(err),
      httpStatus: err instanceof BaseErpError ? err.status : 0,
      status: 'ERROR',
    });
    throw err;
  }
}
```

- [ ] **Step 4: Rodar e confirmar que passa**

```bash
pnpm test tests/integrations/base-erp/sales-orders.test.ts
```

Esperado: 4 passing.

- [ ] **Step 5: Typecheck, lint e commit**

```bash
pnpm typecheck && pnpm lint
git add lib/integrations/base-erp/sales-orders.ts tests/integrations/base-erp/sales-orders.test.ts
git commit -m "feat(nfe): criacao de pedido de venda no Base ERP com chave de idempotencia estavel

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

## Task 5: Emissão da NF-e e Server Action

**Files:**
- Create: `lib/integrations/base-erp/invoices.ts`
- Create: `app/actions/notas-fiscais.ts`
- Test: `tests/integrations/base-erp/invoices.test.ts`

**Interfaces:**
- Consumes: `baseRequest` (Task 2); `criarPedidoVenda` (Task 4); `notasFiscais`, `statusNfeEnum` (Task 1)
- Produces:
  - `emitirNfe(baseSalesOrderId: string): Promise<BaseInvoiceResponse>`
  - `TRANSICOES_VALIDAS: Record<StatusNfe, StatusNfe[]>`
  - `podeTransicionar(de: StatusNfe, para: StatusNfe): boolean`
  - `emitirNfeAction(vendaId: string): Promise<{ success: boolean; error?: string; data?: { notaId: string; status: StatusNfe } }>`
  - `listarNotasAction(): Promise<{ success: boolean; error?: string; data?: NotaFiscalRow[] }>`

- [ ] **Step 1: Escrever o teste que falha**

Crie `tests/integrations/base-erp/invoices.test.ts`:

```ts
// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  emitirNfe,
  podeTransicionar,
} from '@/lib/integrations/base-erp/invoices';

describe('emitirNfe', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    Object.assign(process.env, {
      BASE_ERP_BASE_URL: 'https://api-sandbox.baseerp.com.br',
      BASE_ERP_API_KEY: 'chave-de-teste',
      BASE_WEBHOOK_TOKEN: 'token-de-teste',
    });
  });

  // T05 do §34
  it('chama o endpoint de emissão com type 55', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: 'PROCESSING' }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await emitirNfe('10040055');

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      'https://api-sandbox.baseerp.com.br/api/v1/salesOrders/10040055/invoice',
    );
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ type: '55' });
  });
});

describe('podeTransicionar', () => {
  it('permite o caminho feliz do fluxo fiscal', () => {
    expect(podeTransicionar('DRAFT', 'ORDER_CREATED')).toBe(true);
    expect(podeTransicionar('ORDER_CREATED', 'NFE_REQUESTED')).toBe(true);
    expect(podeTransicionar('NFE_REQUESTED', 'NFE_PROCESSING')).toBe(true);
    expect(podeTransicionar('NFE_PROCESSING', 'NFE_AUTHORIZED')).toBe(true);
    expect(podeTransicionar('NFE_PROCESSING', 'NFE_ERROR')).toBe(true);
  });

  it('bloqueia pular direto de DRAFT para autorizada', () => {
    expect(podeTransicionar('DRAFT', 'NFE_AUTHORIZED')).toBe(false);
  });

  it('bloqueia reabrir uma nota cancelada', () => {
    expect(podeTransicionar('NFE_CANCELLED', 'NFE_REQUESTED')).toBe(false);
  });

  it('permite reemissão a partir de erro', () => {
    expect(podeTransicionar('NFE_ERROR', 'NFE_REQUESTED')).toBe(true);
  });

  it('permite cancelamento só a partir de autorizada', () => {
    expect(podeTransicionar('NFE_AUTHORIZED', 'NFE_CANCEL_REQUESTED')).toBe(
      true,
    );
    expect(podeTransicionar('NFE_PROCESSING', 'NFE_CANCEL_REQUESTED')).toBe(
      false,
    );
  });
});
```

- [ ] **Step 2: Rodar e confirmar que falha**

```bash
pnpm test tests/integrations/base-erp/invoices.test.ts
```

Esperado: FAIL — módulo não resolve.

- [ ] **Step 3: Implementar emissão e máquina de estados**

Crie `lib/integrations/base-erp/invoices.ts`:

```ts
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
```

- [ ] **Step 4: Rodar e confirmar que passa**

```bash
pnpm test tests/integrations/base-erp/invoices.test.ts
```

Esperado: 7 passing.

- [ ] **Step 5: Implementar a Server Action de emissão**

Crie `app/actions/notas-fiscais.ts`. Copie `getAuditActor()` de `app/actions/vendas.ts:29-54` — o padrão do repositório é cada arquivo de action ter o seu:

```ts
'use server';

import { db } from '@/lib/db/client';
import { notasFiscais, type StatusNfe } from '@/db/schema/notas-fiscais';
import { vendas } from '@/db/schema/vendas';
import { auditLogs } from '@/db/schema/audit-logs';
import { auth } from '@/lib/auth/server';
import { headers } from 'next/headers';
import { eq, desc, and } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { criarPedidoVenda } from '@/lib/integrations/base-erp/sales-orders';
import { emitirNfe, podeTransicionar } from '@/lib/integrations/base-erp/invoices';
import { BaseErpError } from '@/lib/integrations/base-erp/client';

// ── Helpers ──────────────────────────────────────────────────────────────────

async function getAuditActor() {
  const reqHeaders = await headers();
  let currentUserId: string | null = null;
  let currentUserName: string = 'Sistema / Usuário';
  let currentUserEmail: string = 'usuario@tiinformatica.com.br';

  try {
    const session = await auth.api.getSession({ headers: reqHeaders });
    if (session?.user) {
      currentUserId = session.user.id;
      currentUserName = session.user.name || session.user.email;
      currentUserEmail = session.user.email;
    }
  } catch {
    // continua com fallback
  }

  const ipAddress =
    reqHeaders.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    reqHeaders.get('x-real-ip') ||
    '::1';
  const userAgent = reqHeaders.get('user-agent') || 'Browser';

  return { currentUserId, currentUserName, currentUserEmail, ipAddress, userAgent };
}

/**
 * Converte a exceção técnica em mensagem que o operador entende.
 * O erro original continua no log (§19: "Não ocultar o erro original").
 */
function mensagemDeErro(err: unknown): string {
  if (err instanceof BaseErpError) {
    if (err.status === 401) {
      return 'Credencial do Base ERP inválida. Verifique a API Key configurada.';
    }
    if (err.status === 422 || err.status === 400) {
      const detalhe =
        typeof err.body === 'object' && err.body !== null
          ? JSON.stringify(err.body)
          : String(err.body ?? '');
      return `O Base ERP recusou os dados da nota. Detalhe: ${detalhe}`;
    }
    if (err.isConflito) {
      return 'Já existe uma emissão em processamento para esta venda. Aguarde o retorno.';
    }
    return `Erro ao falar com o Base ERP (HTTP ${err.status}).`;
  }
  return err instanceof Error ? err.message : 'Erro desconhecido na emissão.';
}

// ── Tipos de saída ───────────────────────────────────────────────────────────

export interface NotaFiscalRow {
  id: string;
  codigo: number;
  vendaNumero: number | null;
  clienteNome: string | null;
  status: StatusNfe;
  numero: string | null;
  serie: string | null;
  chaveAcesso: string | null;
  protocolo: string | null;
  valorTotal: string;
  danfeUrl: string | null;
  xmlUrl: string | null;
  erroMensagem: string | null;
  authorizedAt: Date | null;
  createdAt: Date;
}

// ── Actions ──────────────────────────────────────────────────────────────────

/**
 * Emite a NF-e de uma venda.
 *
 * Fluxo: cria (ou reaproveita) o pedido no Base ERP → grava ORDER_CREATED →
 * dispara a emissão → grava NFE_REQUESTED. O status final vem pelo webhook.
 *
 * NÃO mexe em estoque: a baixa já acontece quando a venda vira APROVADA
 * (app/actions/vendas.ts:621). Baixar aqui seria baixa dupla.
 */
export async function emitirNfeAction(vendaId: string) {
  const actor = await getAuditActor();

  try {
    const [venda] = await db
      .select()
      .from(vendas)
      .where(eq(vendas.id, vendaId))
      .limit(1);

    if (!venda) {
      return { success: false, error: 'Venda não encontrada.' };
    }

    if (venda.status === 'CANCELADA') {
      return { success: false, error: 'Venda cancelada não pode gerar NF-e.' };
    }

    if (venda.status === 'RASCUNHO' || venda.status === 'AGUARDANDO_APROVACAO') {
      return {
        success: false,
        error: 'Aprove a venda antes de emitir a NF-e.',
      };
    }

    // Já existe nota viva para esta venda?
    const [notaExistente] = await db
      .select()
      .from(notasFiscais)
      .where(and(eq(notasFiscais.vendaId, vendaId), eq(notasFiscais.ativo, true)))
      .orderBy(desc(notasFiscais.createdAt))
      .limit(1);

    if (
      notaExistente &&
      !podeTransicionar(notaExistente.status, 'NFE_REQUESTED')
    ) {
      return {
        success: false,
        error:
          `Esta venda já tem NF-e no status ${notaExistente.status}. ` +
          `Não é possível emitir outra.`,
      };
    }

    const externalReference = `VENDA-${String(venda.numero).padStart(6, '0')}`;

    // 1. Pedido no Base ERP (idempotente)
    const baseSalesOrderId = await criarPedidoVenda(vendaId);

    // 2. Cria/atualiza o registro local em ORDER_CREATED
    let notaId: string;
    if (notaExistente) {
      notaId = notaExistente.id;
      await db
        .update(notasFiscais)
        .set({
          status: 'ORDER_CREATED',
          baseSalesOrderId,
          erroCodigo: null,
          erroMensagem: null,
          updatedAt: new Date(),
        })
        .where(eq(notasFiscais.id, notaId));
    } else {
      const [criada] = await db
        .insert(notasFiscais)
        .values({
          vendaId,
          vendaNumero: venda.numero,
          clienteId: venda.clienteId,
          clienteNome: venda.clienteNome,
          provider: 'BASE_ERP',
          modelo: '55',
          externalReference,
          baseSalesOrderId,
          status: 'ORDER_CREATED',
          valorTotal: venda.valorTotal,
          emitidoPorId: actor.currentUserId,
          emitidoPorNome: actor.currentUserName,
        })
        .returning();
      notaId = criada.id;
    }

    // 3. Solicita a emissão
    await emitirNfe(baseSalesOrderId);

    // 4. NFE_REQUESTED — e só. A autorização vem pelo webhook (§12).
    await db
      .update(notasFiscais)
      .set({
        status: 'NFE_REQUESTED',
        requestedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(notasFiscais.id, notaId));

    await db.insert(auditLogs).values({
      tabela: 'notas_fiscais',
      registroId: notaId,
      acao: 'NFE_REQUESTED',
      dadosNovos: { vendaId, baseSalesOrderId, externalReference },
      userId: actor.currentUserId,
      userName: actor.currentUserName,
      userEmail: actor.currentUserEmail,
      ipAddress: actor.ipAddress,
      userAgent: actor.userAgent,
    });

    revalidatePath('/nfe');
    revalidatePath('/pre-venda');

    return {
      success: true,
      data: { notaId, status: 'NFE_REQUESTED' as StatusNfe },
    };
  } catch (err) {
    console.error('[nfe] falha ao emitir', {
      vendaId,
      erro: err instanceof Error ? err.message : String(err),
      status: err instanceof BaseErpError ? err.status : undefined,
    });
    return { success: false, error: mensagemDeErro(err) };
  }
}

/** Lista as notas para a tela /nfe. */
export async function listarNotasAction() {
  try {
    const rows = await db
      .select({
        id: notasFiscais.id,
        codigo: notasFiscais.codigo,
        vendaNumero: notasFiscais.vendaNumero,
        clienteNome: notasFiscais.clienteNome,
        status: notasFiscais.status,
        numero: notasFiscais.numero,
        serie: notasFiscais.serie,
        chaveAcesso: notasFiscais.chaveAcesso,
        protocolo: notasFiscais.protocolo,
        valorTotal: notasFiscais.valorTotal,
        danfeUrl: notasFiscais.danfeUrl,
        xmlUrl: notasFiscais.xmlUrl,
        erroMensagem: notasFiscais.erroMensagem,
        authorizedAt: notasFiscais.authorizedAt,
        createdAt: notasFiscais.createdAt,
      })
      .from(notasFiscais)
      .where(eq(notasFiscais.ativo, true))
      .orderBy(desc(notasFiscais.createdAt));

    return { success: true, data: rows as NotaFiscalRow[] };
  } catch (err) {
    console.error('[nfe] falha ao listar', err);
    return { success: false, error: 'Não foi possível carregar as notas.' };
  }
}
```

- [ ] **Step 6: Rodar a suíte inteira, typecheck e lint**

```bash
pnpm test && pnpm typecheck && pnpm lint
```

Esperado: tudo verde.

- [ ] **Step 7: Commit**

```bash
git add lib/integrations/base-erp/invoices.ts app/actions/notas-fiscais.ts tests/integrations/base-erp/invoices.test.ts
git commit -m "feat(nfe): emissao modelo 55, maquina de estados e server action

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

## Task 6: Webhook do Base ERP

**Files:**
- Create: `lib/integrations/base-erp/webhook-handler.ts`
- Create: `app/api/webhooks/base-erp/route.ts`
- Test: `tests/integrations/base-erp/webhook-handler.test.ts`
- Test: `tests/api/webhook-base-erp.test.ts`

**Interfaces:**
- Consumes: `webhookEventos`, `notasFiscais` (Task 1); `podeTransicionar` (Task 5)
- Produces:
  - `extrairIdentificadores(payload: BaseWebhookPayload): { eventId: string; eventType: string; externalReference: string | null; baseSalesOrderId: string | null }`
  - `processarEventoFiscal(eventoId: string): Promise<void>`
  - Rota `POST /api/webhooks/base-erp`

- [ ] **Step 1: Escrever o teste da rota que falha**

Crie `tests/api/webhook-base-erp.test.ts`:

```ts
// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const insertMock = vi.fn();

vi.mock('@/lib/db/client', () => ({
  db: {
    insert: () => ({
      values: () => ({
        onConflictDoNothing: () => ({ returning: () => insertMock() }),
      }),
    }),
  },
}));

vi.mock('@/lib/integrations/base-erp/webhook-handler', () => ({
  processarEventoFiscal: vi.fn().mockResolvedValue(undefined),
  extrairIdentificadores: (p: Record<string, unknown>) => ({
    eventId: String(p.id ?? ''),
    eventType: String(p.event ?? ''),
    externalReference: null,
    baseSalesOrderId: null,
  }),
}));

import { POST } from '@/app/api/webhooks/base-erp/route';

function req(body: unknown, token: string | null): Request {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (token !== null) headers.set('asaas-access-token', token);
  return new Request('https://app.local/api/webhooks/base-erp', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

const EVENTO = {
  id: 'evt_00001',
  event: 'INVOICE_NFE_AUTHORIZED',
  externalReference: 'VENDA-000001',
};

describe('POST /api/webhooks/base-erp', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(process.env, {
      BASE_ERP_BASE_URL: 'https://api-sandbox.baseerp.com.br',
      BASE_ERP_API_KEY: 'chave-de-teste',
      BASE_WEBHOOK_TOKEN: 'token-secreto',
    });
    insertMock.mockResolvedValue([{ id: 'w1111111-1111-1111-1111-111111111111' }]);
  });

  // T09 do §34
  it('rejeita com 401 quando o token está errado', async () => {
    const res = await POST(req(EVENTO, 'token-errado'));
    expect(res.status).toBe(401);
    expect(insertMock).not.toHaveBeenCalled();
  });

  it('rejeita com 401 quando o header não vem', async () => {
    const res = await POST(req(EVENTO, null));
    expect(res.status).toBe(401);
    expect(insertMock).not.toHaveBeenCalled();
  });

  // T06 do §34
  it('aceita evento válido, persiste e responde 200', async () => {
    const res = await POST(req(EVENTO, 'token-secreto'));
    expect(res.status).toBe(200);
    expect(insertMock).toHaveBeenCalledTimes(1);
  });

  // T07 do §34
  it('responde 200 sem reprocessar quando o evento é duplicado', async () => {
    // onConflictDoNothing devolve array vazio quando já existia
    insertMock.mockResolvedValue([]);
    const { processarEventoFiscal } = await import(
      '@/lib/integrations/base-erp/webhook-handler'
    );

    const res = await POST(req(EVENTO, 'token-secreto'));

    expect(res.status).toBe(200);
    expect(processarEventoFiscal).not.toHaveBeenCalled();
  });

  it('responde 200 mesmo sem eventId, sem quebrar', async () => {
    const res = await POST(req({ event: 'INVOICE_NFE_CREATED' }, 'token-secreto'));
    expect(res.status).toBe(200);
  });
});
```

- [ ] **Step 2: Rodar e confirmar que falha**

```bash
pnpm test tests/api/webhook-base-erp.test.ts
```

Esperado: FAIL — rota não existe.

- [ ] **Step 3: Implementar o handler de eventos**

Crie `lib/integrations/base-erp/webhook-handler.ts`:

```ts
import { eq, and, desc } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { notasFiscais, webhookEventos } from '@/db/schema/notas-fiscais';
import { auditLogs } from '@/db/schema/audit-logs';
import { podeTransicionar } from './invoices';
import type { BaseWebhookPayload } from './types';
import type { StatusNfe } from '@/db/schema/notas-fiscais';

/**
 * Extrai os identificadores do payload do webhook.
 *
 * O §27 proíbe assumir nomes de campo não documentados, e a spec não publica
 * o schema exato do evento. Por isso lemos cada dado por uma lista de nomes
 * plausíveis e caímos no primeiro que existir — em vez de fixar um formato
 * que pode não bater com o payload real e quebrar em produção.
 *
 * Quando o payload real for observado no sandbox (cenário T06), simplifique
 * esta função para os nomes verdadeiros.
 */
export function extrairIdentificadores(payload: BaseWebhookPayload): {
  eventId: string;
  eventType: string;
  externalReference: string | null;
  baseSalesOrderId: string | null;
} {
  const p = payload as Record<string, any>;

  const primeiro = (...candidatos: unknown[]): string | null => {
    for (const c of candidatos) {
      if (typeof c === 'string' && c.length > 0) return c;
      if (typeof c === 'number') return String(c);
    }
    return null;
  };

  const eventId =
    primeiro(p.id, p.eventId, p.event_id) ??
    // Sem id próprio, derivamos um determinístico: mesmo evento gera a mesma
    // chave, o que preserva a deduplicação.
    `derivado:${primeiro(p.event) ?? 'desconhecido'}:${
      primeiro(
        p.externalReference,
        p.invoice?.externalReference,
        p.salesOrder?.externalReference,
      ) ?? 'sem-ref'
    }`;

  return {
    eventId,
    eventType: primeiro(p.event, p.eventType, p.type) ?? 'DESCONHECIDO',
    externalReference: primeiro(
      p.externalReference,
      p.invoice?.externalReference,
      p.salesOrder?.externalReference,
    ),
    baseSalesOrderId: primeiro(
      p.salesOrderId,
      p.salesOrder?.id,
      p.invoice?.salesOrderId,
    ),
  };
}

function extrairDadosFiscais(payload: BaseWebhookPayload): {
  numero: string | null;
  serie: string | null;
  chaveAcesso: string | null;
  protocolo: string | null;
  xmlUrl: string | null;
  danfeUrl: string | null;
} {
  const p = payload as Record<string, any>;
  const nf = p.invoice ?? p.nfe ?? p;
  const str = (v: unknown): string | null =>
    typeof v === 'string' && v.length > 0
      ? v
      : typeof v === 'number'
        ? String(v)
        : null;

  return {
    numero: str(nf.number ?? nf.invoiceNumber ?? nf.numero),
    serie: str(nf.series ?? nf.serie),
    chaveAcesso: str(nf.accessKey ?? nf.key ?? nf.chaveAcesso),
    protocolo: str(nf.protocol ?? nf.protocolo ?? nf.authorizationProtocol),
    xmlUrl: str(nf.xmlUrl ?? nf.xml),
    danfeUrl: str(nf.danfeUrl ?? nf.pdfUrl ?? nf.danfe),
  };
}

function extrairErro(payload: BaseWebhookPayload): {
  codigo: string | null;
  mensagem: string;
} {
  const p = payload as Record<string, any>;
  const fonte = p.error ?? p.invoice ?? p;
  const codigo =
    typeof fonte.code === 'string'
      ? fonte.code
      : typeof fonte.errorCode === 'string'
        ? fonte.errorCode
        : null;
  const mensagem =
    (typeof fonte.message === 'string' && fonte.message) ||
    (typeof fonte.errorMessage === 'string' && fonte.errorMessage) ||
    (typeof fonte.description === 'string' && fonte.description) ||
    // Sem mensagem reconhecível, guardamos o payload cru: perder o motivo da
    // rejeição da SEFAZ é pior que guardar JSON feio (§19).
    JSON.stringify(payload);

  return { codigo, mensagem };
}

const EVENTO_PARA_STATUS: Record<string, StatusNfe> = {
  INVOICE_NFE_CREATED: 'NFE_PROCESSING',
  INVOICE_NFE_AUTHORIZED: 'NFE_AUTHORIZED',
  INVOICE_NFE_ERROR: 'NFE_ERROR',
};

/**
 * Processa um evento já persistido. Chamado fora do ciclo de resposta HTTP,
 * via ctx.waitUntil (§16).
 */
export async function processarEventoFiscal(eventoId: string): Promise<void> {
  const [evento] = await db
    .select()
    .from(webhookEventos)
    .where(eq(webhookEventos.id, eventoId))
    .limit(1);

  if (!evento || evento.processedAt) return;

  try {
    const payload = evento.payload as BaseWebhookPayload;
    const { externalReference, baseSalesOrderId } =
      extrairIdentificadores(payload);
    const novoStatus = EVENTO_PARA_STATUS[evento.eventType];

    if (!novoStatus) {
      await db
        .update(webhookEventos)
        .set({
          processedAt: new Date(),
          erroProcessamento: `Evento ${evento.eventType} não é tratado por este fluxo.`,
        })
        .where(eq(webhookEventos.id, eventoId));
      return;
    }

    // Reconciliação: externalReference primeiro (§5 boas práticas), depois o
    // id do pedido como alternativa.
    const filtro = externalReference
      ? eq(notasFiscais.externalReference, externalReference)
      : baseSalesOrderId
        ? eq(notasFiscais.baseSalesOrderId, baseSalesOrderId)
        : null;

    if (!filtro) {
      await db
        .update(webhookEventos)
        .set({
          processedAt: new Date(),
          erroProcessamento:
            'Evento sem externalReference nem salesOrderId — impossível reconciliar.',
        })
        .where(eq(webhookEventos.id, eventoId));
      return;
    }

    const [nota] = await db
      .select()
      .from(notasFiscais)
      .where(and(filtro, eq(notasFiscais.ativo, true)))
      .orderBy(desc(notasFiscais.createdAt))
      .limit(1);

    if (!nota) {
      await db
        .update(webhookEventos)
        .set({
          processedAt: new Date(),
          erroProcessamento: `Nota não encontrada para ${externalReference ?? baseSalesOrderId}.`,
        })
        .where(eq(webhookEventos.id, eventoId));
      return;
    }

    // Já está no status alvo: evento reentregue. Marca processado e sai.
    if (nota.status === novoStatus) {
      await db
        .update(webhookEventos)
        .set({ processedAt: new Date() })
        .where(eq(webhookEventos.id, eventoId));
      return;
    }

    if (!podeTransicionar(nota.status, novoStatus)) {
      await db
        .update(webhookEventos)
        .set({
          processedAt: new Date(),
          erroProcessamento: `Transição ${nota.status} → ${novoStatus} não é permitida.`,
        })
        .where(eq(webhookEventos.id, eventoId));
      return;
    }

    const patch: Record<string, unknown> = {
      status: novoStatus,
      updatedAt: new Date(),
    };

    if (novoStatus === 'NFE_AUTHORIZED') {
      Object.assign(patch, extrairDadosFiscais(payload), {
        authorizedAt: new Date(),
        erroCodigo: null,
        erroMensagem: null,
      });
      // NÃO baixar estoque aqui: já foi baixado na aprovação da venda
      // (app/actions/vendas.ts:621). Ver "Regras do projeto" no topo do plano.
    }

    if (novoStatus === 'NFE_ERROR') {
      const { codigo, mensagem } = extrairErro(payload);
      Object.assign(patch, { erroCodigo: codigo, erroMensagem: mensagem });
    }

    await db.update(notasFiscais).set(patch).where(eq(notasFiscais.id, nota.id));

    await db.insert(auditLogs).values({
      tabela: 'notas_fiscais',
      registroId: nota.id,
      acao: evento.eventType,
      dadosAntigos: { status: nota.status },
      dadosNovos: patch,
      userId: null,
      userName: 'Webhook Base ERP',
      userEmail: 'webhook@baseerp',
      ipAddress: null,
      userAgent: 'BaseERP-Webhook',
    });

    await db
      .update(webhookEventos)
      .set({ processedAt: new Date() })
      .where(eq(webhookEventos.id, eventoId));
  } catch (err) {
    // Deixa processedAt nulo de propósito: o evento fica pendente e pode ser
    // reprocessado à mão. Perder um evento fiscal em silêncio é inaceitável.
    await db
      .update(webhookEventos)
      .set({
        erroProcessamento: err instanceof Error ? err.message : String(err),
      })
      .where(eq(webhookEventos.id, eventoId));
    console.error('[nfe] falha ao processar evento', eventoId, err);
  }
}
```

- [ ] **Step 4: Implementar a rota do webhook**

Crie `app/api/webhooks/base-erp/route.ts`:

```ts
import { db } from '@/lib/db/client';
import { webhookEventos } from '@/db/schema/notas-fiscais';
import { getIntegrationEnv } from '@/lib/integrations/env';
import {
  extrairIdentificadores,
  processarEventoFiscal,
} from '@/lib/integrations/base-erp/webhook-handler';
import type { BaseWebhookPayload } from '@/lib/integrations/base-erp/types';

/**
 * Agenda trabalho para depois da resposta HTTP.
 * No Worker usa ctx.waitUntil; local, roda solto mesmo (§16).
 */
function agendar(promessa: Promise<unknown>): void {
  try {
    const cfCtx = (globalThis as any)[Symbol.for('__cloudflare-context__')];
    if (cfCtx?.ctx?.waitUntil) {
      cfCtx.ctx.waitUntil(promessa);
      return;
    }
  } catch {
    // Não estamos no Worker
  }
  void promessa.catch((err) =>
    console.error('[nfe] erro no processamento assíncrono', err),
  );
}

/**
 * Webhook fiscal do Base ERP.
 *
 * Ordem obrigatória (§16): valida token → checa duplicidade → salva →
 * responde 200 → processa depois. Nada de processar antes de responder.
 */
export async function POST(request: Request): Promise<Response> {
  // 1. Token (§14). Nunca confiar apenas no conteúdo do JSON.
  const token = request.headers.get('asaas-access-token');
  const { baseWebhookToken } = getIntegrationEnv();

  if (!token || token !== baseWebhookToken) {
    return new Response('Unauthorized', { status: 401 });
  }

  let payload: BaseWebhookPayload;
  try {
    payload = (await request.json()) as BaseWebhookPayload;
  } catch {
    return new Response('Bad Request', { status: 400 });
  }

  const { eventId, eventType } = extrairIdentificadores(payload);

  // 2. Persiste. O unique em (provider, event_id) faz a deduplicação no banco,
  //    não em memória — o Worker pode receber as duas entregas em isolates
  //    diferentes, então checar antes de inserir não seria confiável (§15).
  const inseridos = await db
    .insert(webhookEventos)
    .values({
      provider: 'BASE_ERP',
      eventId,
      eventType,
      payload: payload as object,
    })
    .onConflictDoNothing({
      target: [webhookEventos.provider, webhookEventos.eventId],
    })
    .returning();

  // 3. Array vazio = já existia. Evento duplicado: responde 200 e sai (§15).
  if (inseridos.length === 0) {
    return new Response('OK (duplicado)', { status: 200 });
  }

  // 4. Processa fora do ciclo da resposta.
  agendar(processarEventoFiscal(inseridos[0].id));

  return new Response('OK', { status: 200 });
}
```

- [ ] **Step 5: Rodar o teste da rota**

```bash
pnpm test tests/api/webhook-base-erp.test.ts
```

Esperado: 5 passing.

- [ ] **Step 6: Escrever o teste do handler (T08)**

Crie `tests/integrations/base-erp/webhook-handler.test.ts`:

```ts
// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { extrairIdentificadores } from '@/lib/integrations/base-erp/webhook-handler';

describe('extrairIdentificadores', () => {
  it('lê id e event no formato raiz', () => {
    const r = extrairIdentificadores({
      id: 'evt_123',
      event: 'INVOICE_NFE_AUTHORIZED',
      externalReference: 'VENDA-000001',
    });
    expect(r.eventId).toBe('evt_123');
    expect(r.eventType).toBe('INVOICE_NFE_AUTHORIZED');
    expect(r.externalReference).toBe('VENDA-000001');
  });

  it('lê externalReference aninhado em invoice', () => {
    const r = extrairIdentificadores({
      id: 'evt_124',
      event: 'INVOICE_NFE_ERROR',
      invoice: { externalReference: 'VENDA-000002' },
    });
    expect(r.externalReference).toBe('VENDA-000002');
  });

  it('deriva um eventId estável quando o payload não traz id', () => {
    const payload = {
      event: 'INVOICE_NFE_CREATED',
      externalReference: 'VENDA-000003',
    };
    const a = extrairIdentificadores(payload);
    const b = extrairIdentificadores(payload);
    // Mesmo evento → mesma chave → deduplicação continua funcionando
    expect(a.eventId).toBe(b.eventId);
    expect(a.eventId).toContain('VENDA-000003');
  });

  it('não quebra com payload vazio', () => {
    const r = extrairIdentificadores({});
    expect(r.eventType).toBe('DESCONHECIDO');
    expect(r.externalReference).toBeNull();
  });
});
```

- [ ] **Step 7: Rodar tudo, typecheck, lint**

```bash
pnpm test && pnpm typecheck && pnpm lint
```

Esperado: tudo verde.

- [ ] **Step 8: Commit**

```bash
git add lib/integrations/base-erp/webhook-handler.ts app/api/webhooks/ tests/
git commit -m "feat(nfe): webhook do Base ERP com validacao de token, deduplicacao e processamento via waitUntil

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

## Task 7: Cancelamento e reemissão

**Files:**
- Modify: `app/actions/notas-fiscais.ts` (adicionar duas actions ao final)
- Test: adicionar casos em `tests/integrations/base-erp/invoices.test.ts`

**Interfaces:**
- Consumes: `cancelarNfe`, `reemitirNfe`, `podeTransicionar` (Task 5); `notasFiscais` (Task 1)
- Produces:
  - `cancelarNfeAction(notaId: string, motivo: string): Promise<{ success: boolean; error?: string }>`
  - `reemitirNfeAction(notaId: string): Promise<{ success: boolean; error?: string }>`

- [ ] **Step 1: Escrever os testes que falham**

Adicione ao final de `tests/integrations/base-erp/invoices.test.ts`:

```ts
import { cancelarNfe } from '@/lib/integrations/base-erp/invoices';

describe('cancelarNfe', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    Object.assign(process.env, {
      BASE_ERP_BASE_URL: 'https://api-sandbox.baseerp.com.br',
      BASE_ERP_API_KEY: 'chave-de-teste',
      BASE_WEBHOOK_TOKEN: 'token-de-teste',
    });
  });

  it('recusa motivo com menos de 15 caracteres sem chamar a API', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(cancelarNfe('10040055', 'errei')).rejects.toThrow(
      /15 caracteres/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('usa PUT em invoiceCancel com o motivo', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await cancelarNfe('10040055', 'Cliente desistiu da compra antes da entrega');

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('/api/v1/salesOrders/10040055/invoiceCancel');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body).reason).toBe(
      'Cliente desistiu da compra antes da entrega',
    );
  });
});
```

- [ ] **Step 2: Rodar e confirmar que falha**

```bash
pnpm test tests/integrations/base-erp/invoices.test.ts
```

Esperado: FAIL nos dois casos novos — `cancelarNfe` ainda não está exportada com essa validação (ela foi criada na Task 5; se já passar, siga em frente e registre isso).

- [ ] **Step 3: Implementar as actions**

Adicione ao final de `app/actions/notas-fiscais.ts`:

```ts
import {
  cancelarNfe,
  reemitirNfe,
} from '@/lib/integrations/base-erp/invoices';

/**
 * Cancela uma NF-e autorizada.
 *
 * Só sai de NFE_AUTHORIZED. Cancelamento é operação de domínio: fica em
 * auditoria com usuário, motivo e horário (§21, §32).
 */
export async function cancelarNfeAction(notaId: string, motivo: string) {
  const actor = await getAuditActor();

  try {
    if (motivo.trim().length < 15) {
      return {
        success: false,
        error: 'O motivo do cancelamento precisa ter pelo menos 15 caracteres.',
      };
    }

    const [nota] = await db
      .select()
      .from(notasFiscais)
      .where(eq(notasFiscais.id, notaId))
      .limit(1);

    if (!nota) {
      return { success: false, error: 'Nota fiscal não encontrada.' };
    }

    if (!podeTransicionar(nota.status, 'NFE_CANCEL_REQUESTED')) {
      return {
        success: false,
        error: `Nota no status ${nota.status} não pode ser cancelada.`,
      };
    }

    if (!nota.baseSalesOrderId) {
      return {
        success: false,
        error: 'Nota sem pedido vinculado no Base ERP.',
      };
    }

    await cancelarNfe(nota.baseSalesOrderId, motivo);

    await db
      .update(notasFiscais)
      .set({
        status: 'NFE_CANCEL_REQUESTED',
        motivoCancelamento: motivo.trim(),
        updatedAt: new Date(),
      })
      .where(eq(notasFiscais.id, notaId));

    await db.insert(auditLogs).values({
      tabela: 'notas_fiscais',
      registroId: notaId,
      acao: 'NFE_CANCEL_REQUESTED',
      dadosAntigos: { status: nota.status },
      dadosNovos: { status: 'NFE_CANCEL_REQUESTED', motivo: motivo.trim() },
      userId: actor.currentUserId,
      userName: actor.currentUserName,
      userEmail: actor.currentUserEmail,
      ipAddress: actor.ipAddress,
      userAgent: actor.userAgent,
    });

    revalidatePath('/nfe');
    return { success: true };
  } catch (err) {
    console.error('[nfe] falha ao cancelar', { notaId, erro: String(err) });
    return { success: false, error: mensagemDeErro(err) };
  }
}

/**
 * Reemite uma nota que deu erro.
 *
 * Exige status NFE_ERROR — é uma ação explícita do operador depois de corrigir
 * o cadastro fiscal. O §20 proíbe retry cego de emissão.
 */
export async function reemitirNfeAction(notaId: string) {
  const actor = await getAuditActor();

  try {
    const [nota] = await db
      .select()
      .from(notasFiscais)
      .where(eq(notasFiscais.id, notaId))
      .limit(1);

    if (!nota) {
      return { success: false, error: 'Nota fiscal não encontrada.' };
    }

    if (nota.status !== 'NFE_ERROR') {
      return {
        success: false,
        error:
          `Reemissão só vale para nota com erro. ` +
          `Esta está em ${nota.status}.`,
      };
    }

    if (!nota.baseSalesOrderId) {
      return { success: false, error: 'Nota sem pedido vinculado no Base ERP.' };
    }

    await reemitirNfe(nota.baseSalesOrderId);

    await db
      .update(notasFiscais)
      .set({
        status: 'NFE_REQUESTED',
        erroCodigo: null,
        erroMensagem: null,
        requestedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(notasFiscais.id, notaId));

    await db.insert(auditLogs).values({
      tabela: 'notas_fiscais',
      registroId: notaId,
      acao: 'NFE_REISSUE_REQUESTED',
      dadosAntigos: { status: 'NFE_ERROR', erro: nota.erroMensagem },
      dadosNovos: { status: 'NFE_REQUESTED' },
      userId: actor.currentUserId,
      userName: actor.currentUserName,
      userEmail: actor.currentUserEmail,
      ipAddress: actor.ipAddress,
      userAgent: actor.userAgent,
    });

    revalidatePath('/nfe');
    return { success: true };
  } catch (err) {
    console.error('[nfe] falha ao reemitir', { notaId, erro: String(err) });
    return { success: false, error: mensagemDeErro(err) };
  }
}
```

Note que o `import` de `cancelarNfe`/`reemitirNfe` deve ser movido para o bloco de imports no topo do arquivo — não deixe import no meio.

- [ ] **Step 4: Rodar, typecheck, lint**

```bash
pnpm test && pnpm typecheck && pnpm lint
```

Esperado: tudo verde.

- [ ] **Step 5: Commit**

```bash
git add app/actions/notas-fiscais.ts tests/integrations/base-erp/invoices.test.ts
git commit -m "feat(nfe): cancelamento e reemissao com transicoes validadas e auditoria

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

## Task 8: Interface — tela /nfe e botão na venda

**Files:**
- Create: `components/nfe/types.ts`
- Create: `components/nfe/nfe-table.tsx`
- Create: `components/nfe/emitir-nfe-button.tsx`
- Modify: `app/(app)/nfe/page.tsx` (remove `INVOICES_SAMPLE`)
- Modify: `components/vendas/venda-table.tsx` (ação na linha)

**Interfaces:**
- Consumes: `listarNotasAction`, `emitirNfeAction`, `cancelarNfeAction`, `reemitirNfeAction`, `NotaFiscalRow` (Tasks 5 e 7)
- Produces: componentes de UI; nenhuma API consumida por outras tasks

**Antes de começar:** invoque a skill `tiinformatica-design`. Ela traz o design system do projeto (cores, tipografia Poppins/Inter, tokens, Radix, Tailwind v4). Não improvise estilo.

- [ ] **Step 1: Ler o que já existe**

Leia `app/(app)/nfe/page.tsx` inteiro (189 linhas) e `components/vendas/venda-table.tsx`. O objetivo é **preservar o layout** da tela de NF-e — header, busca, filtros, badges, apresentação da chave de acesso — e trocar só a fonte dos dados. Note quais ícones de `lucide-react` já estão importados: `Receipt`, `Plus`, `Search`, `Filter`, `Download`, `FileCheck2`, `AlertTriangle`, `RefreshCw`, `ExternalLink`, `CheckCircle2` — todos têm uso no estado real.

- [ ] **Step 2: Criar os tipos e o mapa de status da UI**

Crie `components/nfe/types.ts`:

```ts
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
```

- [ ] **Step 3: Trocar o mock por dados reais na página**

Em `app/(app)/nfe/page.tsx`: apague o array `INVOICES_SAMPLE` e o `filteredInvoices` que filtra em cima dele. Converta a página para Server Component que chama `listarNotasAction()` e passa o resultado para `<NfeTable />` (Client Component com a busca e os filtros que já existiam).

Regras da tela, todas derivadas do comportamento assíncrono (§12):
- Status `NFE_REQUESTED`/`NFE_PROCESSING` mostram spinner e o texto "Aguardando retorno da SEFAZ". **Não** prometa prazo.
- Status `NFE_ERROR` mostra `erroMensagem` na íntegra, com botão "Reemitir" chamando `reemitirNfeAction` (§19).
- Status `NFE_AUTHORIZED` libera os botões de DANFE (`danfeUrl`) e XML (`xmlUrl`) quando as URLs existirem, e "Cancelar" abrindo modal com campo de motivo e contador de caracteres (mínimo 15).
- Estado vazio: "Nenhuma nota emitida ainda. Emita a primeira a partir de uma venda aprovada."

- [ ] **Step 4: Criar o botão de emissão**

Crie `components/nfe/emitir-nfe-button.tsx`, um Client Component que recebe `vendaId` e `vendaNumero`, abre um modal de confirmação (a emissão é irreversível — nota autorizada só sai por cancelamento formal), chama `emitirNfeAction` com estado de loading, e exibe o retorno com o helper de toast em `lib/toast.tsx`.

Em caso de erro, mostre a mensagem da action **sem truncar**: ela carrega o motivo da rejeição do Base ERP, que é o que o operador precisa para corrigir o cadastro.

- [ ] **Step 5: Ligar o botão na tabela de vendas**

Em `components/vendas/venda-table.tsx`, adicione a ação "Emitir NF-e" na linha, visível apenas quando `status` for `APROVADA` ou `FATURADA`. Siga o padrão de ações de linha que o arquivo já usa.

- [ ] **Step 6: Rodar o app e conferir na tela**

```bash
pnpm dev
```

Abra `http://localhost:3000/nfe`. Esperado: a tela carrega com o layout preservado e o estado vazio, sem nenhum dado fake. Abra `/pre-venda` e confirme que a ação "Emitir NF-e" aparece só em venda aprovada.

- [ ] **Step 7: Typecheck, lint, testes**

```bash
pnpm typecheck && pnpm lint && pnpm test
```

- [ ] **Step 8: Commit**

```bash
git add components/nfe/ "app/(app)/nfe/page.tsx" components/vendas/venda-table.tsx
git commit -m "feat(nfe): tela de notas com dados reais e acao de emissao na venda

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

## Task 9: Validação em Sandbox e ida para produção

Esta tarefa não escreve código de aplicação — ela fecha os critérios de aceite do §35. **Nada vai para produção antes dela.**

**Files:**
- Create: `docs/nfe-base-erp.md` (runbook)

- [ ] **Step 1: Configurar as credenciais de sandbox**

No `.env` local (não commitado):

```bash
BASE_ERP_BASE_URL=https://api-sandbox.baseerp.com.br
BASE_ERP_API_KEY=<chave de sandbox do Base ERP>
BASE_WEBHOOK_TOKEN=<gere com: openssl rand -hex 32>
```

No painel do Base ERP: **NF-e → Ambiente → Homologação** (§33).

- [ ] **Step 2: Expor o webhook e cadastrá-lo**

O webhook precisa de URL pública. Em desenvolvimento, use um túnel (`cloudflared tunnel --url http://localhost:3000`).

Cadastre via `POST /api/v1/webhooks` com `authToken` igual ao `BASE_WEBHOOK_TOKEN`, `sendType: "NON_SEQUENTIALLY"` e os três eventos `INVOICE_NFE_CREATED`, `INVOICE_NFE_AUTHORIZED`, `INVOICE_NFE_ERROR` (§13).

- [ ] **Step 3: Executar os 12 cenários do §34**

Rode T01 a T12 contra o sandbox e marque cada um:

- [ ] T01 cliente válido → id salvo em `clientes.base_customer_id`
- [ ] T02 produto com NCM válido → id salvo em `produtos.base_product_id`
- [ ] T03 pedido com 1 produto → `salesOrderId` salvo em `vendas.base_sales_order_id`
- [ ] T04 repetir a emissão da mesma venda → não cria segundo pedido
- [ ] T05 `POST /invoice` type=55 → solicitação aceita, status `NFE_REQUESTED`
- [ ] T06 webhook `INVOICE_NFE_AUTHORIZED` → status `NFE_AUTHORIZED`, chave e protocolo gravados
- [ ] T07 reenviar o mesmo evento → processa uma vez só, responde 200
- [ ] T08 forçar rejeição (NCM inválido cadastrado direto no Base) → `NFE_ERROR` com mensagem persistida
- [ ] T09 `asaas-access-token` incorreto → HTTP 401, nada gravado
- [ ] T10 API Key inválida → HTTP 401 tratado com mensagem clara na tela
- [ ] T11 venda sem item → emissão bloqueada antes de chamar a API
- [ ] T12 timeout simulado → retry controlado, sem pedido duplicado

- [ ] **Step 4: Capturar o payload real do webhook e simplificar o parser**

Depois do T06, leia o payload real:

```sql
select event_type, payload from webhook_eventos order by created_at desc limit 5;
```

Com o formato verdadeiro em mãos, substitua os fallbacks tolerantes de `extrairIdentificadores` e `extrairDadosFiscais` pelos nomes reais. Isso fecha a pendência que o §27 deixa aberta de propósito. Mantenha um teste com o payload real capturado.

- [ ] **Step 5: Escrever o runbook**

Crie `docs/nfe-base-erp.md` cobrindo: como configurar env em local e em produção (`wrangler secret put`), como trocar sandbox→produção, como ler `webhook_eventos` com `processed_at` nulo, como reprocessar um evento manualmente, e o que fazer quando uma nota fica presa em `NFE_PROCESSING`.

- [ ] **Step 6: Subir os secrets de produção**

```bash
wrangler secret put BASE_ERP_BASE_URL
wrangler secret put BASE_ERP_API_KEY
wrangler secret put BASE_WEBHOOK_TOKEN
```

`BASE_ERP_BASE_URL` em produção é `https://api.baseerp.com.br` e a API Key é a **de produção** — são credenciais diferentes das de sandbox (§5).

- [ ] **Step 7: Emitir uma nota real de validação**

Com o certificado A1 configurado no Base ERP e o ambiente em Produção, emita **uma** nota real de valor baixo e confirme o ciclo completo: autorização, chave de acesso, DANFE e XML acessíveis.

- [ ] **Step 8: Commit**

```bash
git add docs/nfe-base-erp.md lib/integrations/base-erp/webhook-handler.ts tests/
git commit -m "docs(nfe): runbook de operacao e parser do webhook ajustado ao payload real

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

## Fora de escopo (decisões registradas)

- **Cobrança Asaas (§9 Etapa 3, Fase 6 do §37).** É opcional para emitir NF-e e conflita com o módulo `contas_receber`, que já gera títulos a partir da venda (`app/actions/contas-receber.ts`). Integrar cobrança Asaas exigiria decidir quem é a fonte de verdade financeira — pergunta de negócio, não técnica. As colunas `clientes.asaas_customer_id` e `notas_fiscais.provider = 'ASAAS'` já nascem prontas para quando isso for retomado.
- **NFC-e modelo 65.** O enum aceita `'65'`, mas nenhum fluxo emite. Venda no balcão para consumidor final é outro documento, com CSC e contingência próprios.
- **n8n (§28).** Decisão do usuário: todo o fluxo fiscal vive na aplicação.
- **Baixa de estoque na autorização (§18).** Já feita na aprovação da venda. Ver "Regras do projeto" no topo.
- **Emissão a partir de Ordem de Serviço.** `ordens_servico` não tem campos de valor nem itens. Além disso, serviço é NFS-e (municipal), não NF-e 55.

---

## Perguntas em aberto para o usuário

Nenhuma bloqueia o início da Task 1 — todas são necessárias só a partir da Task 9.

1. **Base ERP está ativado na conta Asaas?** É pré-requisito do §4.2 e não dá para contratar por API.
2. **Certificado A1 já foi emitido e carregado no Base ERP?** A3 não funciona para emissão via API (§4, "Importante sobre certificado digital").
3. **Série e numeração da NF-e já estão configuradas no painel do Base ERP?** (§4.5) O plano não envia `series` no payload — assume que o Base controla.
4. **Inscrição Estadual e regime tributário da TI Informática** (§4.3, §4.4) — precisam estar no cadastro do Base ERP antes do T07.
5. **Frete:** o plano fixa `typeOfShipping: 'SEM_FRETE'`. Se houver entrega com transportadora, é preciso decidir onde guardar transportadora e volumes — hoje não existe esse cadastro.
6. **Domínio público do webhook em produção** para cadastrar no Base ERP.
