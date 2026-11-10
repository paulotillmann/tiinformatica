// Liga as Edge Functions fiscais ao ambiente (Secrets). Usado pelos index.ts
// e pelo servidor de teste — a mesma fiação nos dois.
//
//   SUPABASE_DB_URL             padrão das Edge Functions (conexão direta ao Postgres)
//   NOTAAS_API_KEY              chave do projeto na Notaas
//   NOTAAS_BASE_URL             opcional (padrão em _shared/fiscal.ts)
//   NOTAAS_TIMEOUT_EMISSAO_MS   opcional, 1000–60000 (padrão 25000)
//   NOTAAS_TIMEOUT_STATUS_MS    opcional, 1000–60000 (padrão 10000)
//   NOTAAS_TIMEOUT_XML_MS       opcional, 1000–60000 (padrão 15000)
//   NOTAAS_WEBHOOK_SECRET       lido em _shared/fiscal.ts
//   FISCAL_EDGE_SECRET          lido em _shared/fiscal.ts (exigeChamadaInterna)
//   NFE_PRODUCAO_AUTORIZADA     trava de produção (Etapa 9): só "true" libera.
//                               Lida a cada pedido, sem valor padrão.
//   NOTAAS_ORG_TOKEN            opcional: token de organização (ntaas_org_,
//   NOTAAS_PROJECT_ID           escopo projects:read) + id do projeto, para
//                               conferir o ambiente na Notaas antes de emitir
//                               (_shared/notaas-org.ts). Os dois ou nenhum.
//   NFE_FUNCOES_URL             opcional: base das Edges para o disparo do
//                               e-mail automático (padrão SUPABASE_URL/functions/v1).

import postgres from 'npm:postgres@3.4.9';
import { NOTAAS_API_KEY, NOTAAS_BASE_URL, NOTAAS_ORG_TOKEN, NOTAAS_PROJECT_ID, segredoInterno } from './fiscal.ts';
import { disparaEmailAutomatico, disparoDoAmbiente } from './email-automatico.ts';
import type { ConfigNotaas } from './notaas.ts';
import { TIMEOUT_ORG_MS, type ConfigNotaasOrg } from './notaas-org.ts';

let pool: postgres.Sql | null | undefined;

/** Um pool por processo. prepare: false — compatível com o pooler de transação. */
export function sqlDoAmbiente(): postgres.Sql | null {
  if (pool === undefined) {
    const dbUrl = Deno.env.get('SUPABASE_DB_URL');
    pool = dbUrl ? postgres(dbUrl, { prepare: false, max: 3, idle_timeout: 20, onnotice: () => {} }) : null;
  }
  return pool;
}

function timeout(variavel: string, padrao: number): number {
  const v = Number(Deno.env.get(variavel));
  return Number.isFinite(v) && v >= 1000 && v <= 60_000 ? v : padrao;
}

export function notaasDoAmbiente(variavelTimeout: string, padrao: number): ConfigNotaas | null {
  return NOTAAS_API_KEY ? { baseUrl: NOTAAS_BASE_URL, apiKey: NOTAAS_API_KEY, timeoutMs: timeout(variavelTimeout, padrao) } : null;
}

/** Conferência do ambiente na Notaas: só com token de organização E id do projeto. */
export function notaasOrgDoAmbiente(): ConfigNotaasOrg | null {
  return NOTAAS_ORG_TOKEN && NOTAAS_PROJECT_ID
    ? { baseUrl: NOTAAS_BASE_URL, token: NOTAAS_ORG_TOKEN, projetoId: NOTAAS_PROJECT_ID, timeoutMs: timeout('NOTAAS_TIMEOUT_ORG_MS', TIMEOUT_ORG_MS) }
    : null;
}

/**
 * Etapa 8.4: dispara o envio automático do e-mail (Edge nfe-email) quando a
 * nota fica autorizada/cancelada. Sem a URL das funções ou o segredo interno,
 * não dispara (a nfe-email confere a trava NFE_EMAIL_AUTOMATICO).
 */
export function aoAutorizarOuCancelarDoAmbiente(): (documentoId: string) => void {
  const cfg = disparoDoAmbiente(segredoInterno());
  return (documentoId) => disparaEmailAutomatico(cfg, documentoId);
}

/** Valor CRU de NFE_PRODUCAO_AUTORIZADA, lido a cada pedido (ver producaoAutorizada). */
export const flagProducao = (): string | undefined => Deno.env.get('NFE_PRODUCAO_AUTORIZADA');
