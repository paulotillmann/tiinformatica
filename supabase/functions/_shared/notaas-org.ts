// Conferência do AMBIENTE do projeto na Notaas antes de emitir (Etapa 9).
//
// A chave de projeto (ntaas_) não enxerga o ambiente do projeto: a Notaas só
// o expõe na Org API, com token de organização (ntaas_org_, escopo
// projects:read): GET /org/projects/{id} → { ..., "ambiente": 1 | 2 }
// (1 = Produção, 2 = Homologação). Por isso a conferência é OPCIONAL:
//   - NOTAAS_ORG_TOKEN + NOTAAS_PROJECT_ID configurados → a nfe-emitir só
//     envia se o ambiente da Notaas for o do documento (fail-closed: sem
//     resposta segura, nada é enviado);
//   - sem eles → não há conferência prévia; a divergência só aparece depois,
//     pelo tpAmb da consulta de status/webhook, e trava as emissões novas.
//
// Só leitura na Notaas. Puro (sem Deno): o Vitest cobre contra servidor local.

import { leRetryAfter, limpaTexto } from './notaas.ts';

export interface ConfigNotaasOrg {
  baseUrl: string;
  token: string;
  projetoId: string;
  timeoutMs: number;
  fetch?: typeof fetch;
}

export const TIMEOUT_ORG_MS = 10_000;

export type ResultadoAmbienteNotaas =
  | { tipo: 'ok'; tpAmb: 1 | 2; httpStatus: number }
  | {
    tipo: 'falha';
    motivo: 'timeout' | 'erro_servidor' | 'resposta_inesperada' | 'recusada' | 'nao_encontrado';
    httpStatus: number | null;
    mensagem: string;
    retryAfterSegundos: number | null;
  };

const ID_PROJETO = /^[A-Za-z0-9_-]{1,100}$/;

/** Interpreta a resposta de GET /org/projects/{id}. Pura: testável sem rede. */
export function interpretaProjeto(
  httpStatus: number,
  corpoTexto: string,
  retryAfter: string | null,
  projetoId: string,
  segredos: string[] = [],
): ResultadoAmbienteNotaas {
  const falha = (motivo: Extract<ResultadoAmbienteNotaas, { tipo: 'falha' }>['motivo'], mensagem: string, retry: number | null = null) =>
    ({ tipo: 'falha', motivo, httpStatus, mensagem: limpaTexto(mensagem, segredos), retryAfterSegundos: retry }) as const;

  if (httpStatus === 404) return falha('nao_encontrado', 'A Notaas não encontrou o projeto configurado (NOTAAS_PROJECT_ID).');
  if (httpStatus === 401 || httpStatus === 403) return falha('recusada', 'A Notaas recusou o token de organização (NOTAAS_ORG_TOKEN).');
  if (httpStatus === 429) return falha('recusada', 'Limite de requisições da Notaas.', leRetryAfter(retryAfter));
  if (httpStatus >= 400 && httpStatus < 500) return falha('recusada', `Notaas respondeu HTTP ${httpStatus}.`);
  if (httpStatus < 200 || httpStatus >= 300) return falha('erro_servidor', `Notaas respondeu HTTP ${httpStatus}.`);

  let c: Record<string, unknown>;
  try {
    const bruto = JSON.parse(corpoTexto);
    if (!bruto || typeof bruto !== 'object' || Array.isArray(bruto)) return falha('resposta_inesperada', 'Resposta do projeto fora do formato.');
    c = bruto as Record<string, unknown>;
  } catch {
    return falha('resposta_inesperada', 'Resposta do projeto ilegível.');
  }
  // A resposta tem de ser do projeto pedido. Sem id no corpo, vale a URL.
  if (c.id !== undefined && c.id !== projetoId) return falha('resposta_inesperada', 'Resposta de outro projeto.');
  const amb = c.ambiente;
  if (amb !== 1 && amb !== 2) return falha('resposta_inesperada', 'A Notaas não informou o ambiente do projeto.');
  return { tipo: 'ok', tpAmb: amb, httpStatus };
}

/** GET {baseUrl}/org/projects/{projetoId}. Só leitura; nunca repete a chamada. */
export async function consultarAmbienteNotaas(cfg: ConfigNotaasOrg): Promise<ResultadoAmbienteNotaas> {
  if (!ID_PROJETO.test(cfg.projetoId)) {
    return { tipo: 'falha', motivo: 'nao_encontrado', httpStatus: null, mensagem: 'NOTAAS_PROJECT_ID inválido.', retryAfterSegundos: null };
  }
  const f = cfg.fetch ?? fetch;
  const url = `${cfg.baseUrl.replace(/\/+$/, '')}/org/projects/${encodeURIComponent(cfg.projetoId)}`;
  const controle = new AbortController();
  const timer = setTimeout(() => controle.abort(), cfg.timeoutMs);
  try {
    const resp = await f(url, {
      method: 'GET',
      headers: { Accept: 'application/json', 'x-api-key': cfg.token },
      signal: controle.signal,
    });
    const texto = await resp.text();
    return interpretaProjeto(resp.status, texto, resp.headers.get('retry-after'), cfg.projetoId, [cfg.token]);
  } catch (err) {
    const abortado = controle.signal.aborted || (err as { name?: string })?.name === 'AbortError';
    return abortado
      ? { tipo: 'falha', motivo: 'timeout', httpStatus: null, mensagem: `Sem resposta da Notaas em ${cfg.timeoutMs} ms.`, retryAfterSegundos: null }
      : { tipo: 'falha', motivo: 'resposta_inesperada', httpStatus: null, mensagem: 'Falha de comunicação com a Notaas.', retryAfterSegundos: null };
  } finally {
    clearTimeout(timer);
  }
}
