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

      // A leitura do corpo é isolada do fetch: se falhar (stream já
      // consumido, corpo corrompido), ainda temos um status HTTP válido do
      // servidor e não devemos tratar isso como falha de rede retriável.
      let texto = '';
      try {
        texto = await response.text();
      } catch {
        texto = '';
      }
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
