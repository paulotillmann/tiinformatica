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

/**
 * Lê apenas o token do webhook.
 *
 * O endpoint de webhook não fala com a API do Base ERP — ele só valida o
 * header e grava o evento. Exigir a API key aqui transformaria uma
 * configuração incompleta em 500, e o Base ERP passaria a reentregar o
 * evento indefinidamente.
 */
export function getWebhookToken(): string {
  return requireEnv('BASE_WEBHOOK_TOKEN');
}
