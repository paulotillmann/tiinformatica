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

import postgres from 'npm:postgres@3.4.9';
import { NOTAAS_API_KEY, NOTAAS_BASE_URL } from './fiscal.ts';
import type { ConfigNotaas } from './notaas.ts';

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
