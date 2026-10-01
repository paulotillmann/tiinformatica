// Cliente da API da Notaas usado pelas Edge Functions fiscais.
//
// Centraliza URL base, timeout, autenticação (x-api-key), leitura da resposta
// e sanitização de erro. Recebe tudo por parâmetro (nenhuma URL fixa aqui) e
// não usa API do Deno: o Vitest testa este módulo contra um servidor local.
//
// Semântica do POST /nfe/emitir (a Notaas NÃO aceita chave de idempotência):
//   aceita     2xx com invoiceId — a nota existe na Notaas;
//   rejeitada  400/422 — payload recusado, a nota NÃO foi criada;
//   recusada   401/403/429 e demais 4xx — barrado antes de criar a nota;
//   incerta    5xx, timeout, falha de rede, corpo ilegível, 2xx sem invoiceId —
//              NÃO se sabe se a nota foi criada. Nunca reenviar sozinho.

import { chaveValida, dataIsoValida, inteiroEntre, protocoloValido, type InformeNotaas } from './nfe-estado.ts';

export interface ConfigNotaas {
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
  fetch?: typeof fetch;
}

export type ResultadoEmissaoNotaas =
  | { tipo: 'aceita'; invoiceId: string; status: 'queued'; tpAmb: 1 | 2 | null; criadaEm: string | null; httpStatus: number }
  | { tipo: 'rejeitada'; httpStatus: number; codigo: string | null; mensagem: string; campos: string[] }
  | { tipo: 'recusada'; httpStatus: number; mensagem: string; retryAfterSegundos: number | null }
  | { tipo: 'incerta'; motivo: 'timeout' | 'erro_servidor' | 'resposta_inesperada'; httpStatus: number | null; mensagem: string };

export const TIMEOUT_EMISSAO_MS = 25_000;

/** Remove segredos conhecidos e qualquer coisa com cara de chave da Notaas; corta. */
export function limpaTexto(texto: unknown, segredos: string[] = [], max = 300): string {
  let limpo = typeof texto === 'string' ? texto : texto === undefined || texto === null ? '' : String(texto);
  for (const s of segredos) if (s) limpo = limpo.split(s).join('[redacted]');
  return limpo
    .replace(/ntaas_[A-Za-z0-9_-]+/g, 'ntaas_[redacted]')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .trim()
    .slice(0, max);
}

/** Retry-After em segundos (inteiro) ou data HTTP; null se ausente/ilegível. */
export function leRetryAfter(valor: string | null, agora = Date.now()): number | null {
  if (!valor) return null;
  const t = valor.trim();
  if (/^\d+$/.test(t)) return Number(t);
  const data = Date.parse(t);
  if (Number.isNaN(data)) return null;
  return Math.max(0, Math.ceil((data - agora) / 1000));
}

function mensagemDeErro(corpo: unknown): { codigo: string | null; mensagem: string | null; campos: string[] } {
  const c = corpo as { error?: unknown; message?: unknown; campos?: unknown } | null;
  const e = c?.error as { code?: unknown; message?: unknown; campos?: unknown } | string | undefined;
  const codigo = typeof e === 'object' && typeof e?.code === 'string' ? e.code : null;
  const mensagem =
    typeof e === 'string' ? e
      : typeof e === 'object' && typeof e?.message === 'string' ? e.message
        : typeof c?.message === 'string' ? c.message
          : null;
  const bruto = (typeof e === 'object' && Array.isArray(e?.campos) ? e.campos : Array.isArray(c?.campos) ? c.campos : []) as unknown[];
  const campos = bruto.slice(0, 50).map((x) => (typeof x === 'string' ? x : JSON.stringify(x)));
  return { codigo, mensagem, campos };
}

/** Interpreta a resposta HTTP de POST /nfe/emitir. Pura: testável sem rede. */
export function interpretaEmissao(
  httpStatus: number,
  corpoTexto: string,
  retryAfter: string | null,
  segredos: string[] = [],
): ResultadoEmissaoNotaas {
  let corpo: unknown = null;
  let jsonValido = true;
  try {
    corpo = corpoTexto ? JSON.parse(corpoTexto) : null;
  } catch {
    jsonValido = false;
  }

  if (httpStatus >= 200 && httpStatus < 300) {
    const c = corpo as { invoiceId?: unknown; tpAmb?: unknown; createdAt?: unknown } | null;
    const invoiceId = jsonValido && typeof c?.invoiceId === 'string' ? c.invoiceId.trim() : '';
    if (!invoiceId || invoiceId.length > 200) {
      return { tipo: 'incerta', motivo: 'resposta_inesperada', httpStatus, mensagem: 'Notaas respondeu sucesso sem invoiceId legível.' };
    }
    const tpAmb = c?.tpAmb === 1 || c?.tpAmb === 2 ? c.tpAmb : null;
    return {
      tipo: 'aceita',
      invoiceId,
      // 202 = aceita na fila da Notaas.
      status: 'queued',
      tpAmb,
      criadaEm: typeof c?.createdAt === 'string' ? limpaTexto(c.createdAt, segredos, 40) : null,
      httpStatus,
    };
  }

  const { codigo, mensagem, campos } = jsonValido ? mensagemDeErro(corpo) : { codigo: null, mensagem: null, campos: [] };
  const msg = limpaTexto(mensagem ?? `HTTP ${httpStatus}`, segredos);

  if (httpStatus === 400 || httpStatus === 422) {
    return {
      tipo: 'rejeitada',
      httpStatus,
      codigo: codigo ? limpaTexto(codigo, segredos, 60) : null,
      mensagem: msg,
      campos: campos.map((x) => limpaTexto(x, segredos, 200)),
    };
  }
  if (httpStatus >= 400 && httpStatus < 500) {
    return {
      tipo: 'recusada',
      httpStatus,
      mensagem: httpStatus === 401 || httpStatus === 403 ? 'Notaas recusou a autenticação/autorização do projeto.' : msg,
      retryAfterSegundos: httpStatus === 429 ? leRetryAfter(retryAfter) : null,
    };
  }
  return { tipo: 'incerta', motivo: 'erro_servidor', httpStatus, mensagem: `Notaas respondeu HTTP ${httpStatus}.` };
}

/**
 * POST {baseUrl}/nfe/emitir com o corpo EXATO recebido (texto JSON já
 * canônico). Nunca repete a chamada.
 */
export async function emitirNaNotaas(cfg: ConfigNotaas, corpoJson: string): Promise<ResultadoEmissaoNotaas> {
  const f = cfg.fetch ?? fetch;
  const url = `${cfg.baseUrl.replace(/\/+$/, '')}/nfe/emitir`;
  const controle = new AbortController();
  const timer = setTimeout(() => controle.abort(), cfg.timeoutMs);
  try {
    const resp = await f(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'x-api-key': cfg.apiKey },
      body: corpoJson,
      signal: controle.signal,
    });
    const texto = await resp.text();
    return interpretaEmissao(resp.status, texto, resp.headers.get('retry-after'), [cfg.apiKey]);
  } catch (err) {
    const abortado = controle.signal.aborted || (err as { name?: string })?.name === 'AbortError';
    return abortado
      ? { tipo: 'incerta', motivo: 'timeout', httpStatus: null, mensagem: `Sem resposta da Notaas em ${cfg.timeoutMs} ms.` }
      : { tipo: 'incerta', motivo: 'resposta_inesperada', httpStatus: null, mensagem: 'Falha de comunicação com a Notaas.' };
  } finally {
    clearTimeout(timer);
  }
}

// ── GET /nfe/invoices/{invoiceId}/status ─────────────────────────────────────
//
//   ok             200 com status conhecido e o MESMO invoiceId pedido;
//   nao_encontrada 404 — a nota não existe ou não é deste projeto (API key);
//   falha          401/403/429/5xx/timeout/corpo ilegível/resposta incompleta.
// Consultar nunca muda nada na Notaas; quem decide o que gravar é
// _shared/nfe-estado.ts.

export const TIMEOUT_STATUS_MS = 10_000;

const STATUS_NOTAAS = new Set(['queued', 'processing', 'issued', 'error', 'cancelled', 'inutilized']);

export interface StatusNotaasOk extends Omit<InformeNotaas, 'origem'> {
  tipo: 'ok';
  invoiceId: string;
  modelo: number | null;
  criadaEm: string | null;
  /** Só dígitos; a Notaas manda em issued/cancelled. Usado para conferir conciliação. */
  destCpfCnpj: string | null;
  httpStatus: number;
}

export type ResultadoStatusNotaas =
  | StatusNotaasOk
  | { tipo: 'nao_encontrada'; httpStatus: 404 }
  | {
    tipo: 'falha';
    motivo: 'timeout' | 'erro_servidor' | 'resposta_inesperada' | 'recusada';
    httpStatus: number | null;
    mensagem: string;
    retryAfterSegundos: number | null;
  };

const numero = (...vs: unknown[]) => {
  for (const v of vs) if (typeof v === 'number' && Number.isFinite(v)) return v;
  return null;
};
const primeiro = (...vs: unknown[]) => vs.find((v) => v !== undefined && v !== null);

/** Interpreta a resposta HTTP de GET status. Pura: testável sem rede. */
export function interpretaStatus(
  httpStatus: number,
  corpoTexto: string,
  retryAfter: string | null,
  invoiceIdPedido: string,
  segredos: string[] = [],
): ResultadoStatusNotaas {
  if (httpStatus === 404) return { tipo: 'nao_encontrada', httpStatus: 404 };
  const falha = (motivo: 'timeout' | 'erro_servidor' | 'resposta_inesperada' | 'recusada', mensagem: string, retry: number | null = null) =>
    ({ tipo: 'falha', motivo, httpStatus, mensagem, retryAfterSegundos: retry }) as const;

  if (httpStatus === 401 || httpStatus === 403) return falha('recusada', 'Notaas recusou a autenticação/autorização do projeto.');
  if (httpStatus === 429) return falha('recusada', 'Limite de requisições da Notaas.', leRetryAfter(retryAfter));
  if (httpStatus >= 400 && httpStatus < 500) return falha('recusada', `Notaas respondeu HTTP ${httpStatus}.`);
  if (httpStatus >= 500 || httpStatus < 200 || httpStatus >= 300) return falha('erro_servidor', `Notaas respondeu HTTP ${httpStatus}.`);

  let c: Record<string, unknown>;
  try {
    const bruto = JSON.parse(corpoTexto);
    if (!bruto || typeof bruto !== 'object' || Array.isArray(bruto)) return falha('resposta_inesperada', 'Resposta de status fora do formato.');
    c = bruto as Record<string, unknown>;
  } catch {
    return falha('resposta_inesperada', 'Resposta de status ilegível.');
  }

  const status = c.status;
  if (typeof status !== 'string' || !STATUS_NOTAAS.has(status)) return falha('resposta_inesperada', 'Resposta de status sem status conhecido.');
  // A resposta tem de ser da nota pedida. Sem invoiceId no corpo, vale a URL.
  if (c.invoiceId !== undefined && c.invoiceId !== invoiceIdPedido) return falha('resposta_inesperada', 'Resposta de status de outra nota.');

  const chaveBruta = c.chaveAcesso;
  const chave = chaveValida(chaveBruta);
  // Autorizada sem chave de acesso legível: incompleta, não se aplica.
  if ((status === 'issued' || status === 'cancelled') && chave === null) return falha('resposta_inesperada', 'Resposta de status incompleta (sem chave de acesso).');

  const tp = c.tpAmb;
  return {
    tipo: 'ok',
    httpStatus,
    invoiceId: invoiceIdPedido,
    status: status as StatusNotaasOk['status'],
    tpAmb: tp === 1 || tp === 2 ? tp : null,
    modelo: inteiroEntre(c.modelo, 1, 99),
    criadaEm: dataIsoValida(c.createdAt),
    numero: inteiroEntre(primeiro(c.numero, c.nNf), 1, 999_999_999),
    serie: inteiroEntre(c.serie, 0, 999),
    chaveAcesso: chave,
    protocolo: protocoloValido(primeiro(c.protocolo, c.nProt)),
    codigoStatus: inteiroEntre(primeiro(c.codigoStatus, c.cStat), 1, 999),
    motivo: limpaTexto(primeiro(c.motivo, c.xMotivo) ?? '', segredos, 500) || null,
    dataAutorizacao: dataIsoValida(primeiro(c.dataRecebimento, c.dhRecbto)),
    valorTotal: numero(c.valorTotal, c.vNf),
    valorProdutos: numero(c.valorProdutos, c.vProd),
    valorTributos: numero(c.valorTributos, c.vTrib),
    mensagemErro: limpaTexto(c.errorMessage ?? '', segredos, 500) || null,
    destCpfCnpj: typeof c.destCpfCnpj === 'string' ? c.destCpfCnpj.replace(/\D/g, '').slice(0, 14) || null : null,
  };
}

/** Só os campos que a regra de estado usa (sem metadados HTTP nem de conferência). */
export function informeDoStatus(r: StatusNotaasOk): Omit<InformeNotaas, 'origem'> {
  return {
    status: r.status, tpAmb: r.tpAmb, numero: r.numero, serie: r.serie, chaveAcesso: r.chaveAcesso,
    protocolo: r.protocolo, codigoStatus: r.codigoStatus, motivo: r.motivo, dataAutorizacao: r.dataAutorizacao,
    valorTotal: r.valorTotal, valorProdutos: r.valorProdutos, valorTributos: r.valorTributos, mensagemErro: r.mensagemErro,
  };
}

/** GET {baseUrl}/nfe/invoices/{invoiceId}/status. Nunca repete a chamada. */
export async function consultarStatusNaNotaas(cfg: ConfigNotaas, invoiceId: string): Promise<ResultadoStatusNotaas> {
  const f = cfg.fetch ?? fetch;
  const url = `${cfg.baseUrl.replace(/\/+$/, '')}/nfe/invoices/${encodeURIComponent(invoiceId)}/status`;
  const controle = new AbortController();
  const timer = setTimeout(() => controle.abort(), cfg.timeoutMs);
  try {
    const resp = await f(url, {
      method: 'GET',
      headers: { Accept: 'application/json', 'x-api-key': cfg.apiKey },
      signal: controle.signal,
    });
    const texto = await resp.text();
    return interpretaStatus(resp.status, texto, resp.headers.get('retry-after'), invoiceId, [cfg.apiKey]);
  } catch (err) {
    const abortado = controle.signal.aborted || (err as { name?: string })?.name === 'AbortError';
    return abortado
      ? { tipo: 'falha', motivo: 'timeout', httpStatus: null, mensagem: `Sem resposta da Notaas em ${cfg.timeoutMs} ms.`, retryAfterSegundos: null }
      : { tipo: 'falha', motivo: 'resposta_inesperada', httpStatus: null, mensagem: 'Falha de comunicação com a Notaas.', retryAfterSegundos: null };
  } finally {
    clearTimeout(timer);
  }
}
