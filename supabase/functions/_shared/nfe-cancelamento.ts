// Cancelamento de NF-e (Etapa 7) — regras PURAS, usadas pela Edge
// nfe-cancelar e pelo Next (mesma regra nos dois lados). Sem Deno, sem banco.
//
//   - motivo (xJust): obrigatório, 15 a 255 caracteres depois de limpo;
//   - prazo legal: 24 h a partir da autorização (dhRecbto → emitida_em),
//     padrão nacional do Ajuste SINIEF 07/05, cl. 12ª — MG não tem janela
//     estendida. A Notaas e a SEFAZ conferem de novo;
//   - só nota autorizada (issued), com invoiceId e chave; de homologação, ou
//     de produção com a trava NFE_PRODUCAO_AUTORIZADA (ambiente-nfe.ts);
//   - um pedido aceito pela Notaas fica "em andamento" por ESPERA_NOVO_PEDIDO;
//     depois disso pode ser repetido (cancelar duas vezes é idempotente na
//     SEFAZ: 218/573 viram cancelamento confirmado).
//
// POST {baseUrl}/nfe/cancelar { invoiceId, motivo } (docs.notaas.com.br):
//   202 aceito (a SEFAZ responde depois: status/webhook nfe.cancelled);
//   400/422 recusado (estado, prazo, certificado...) — nada foi pedido;
//   401/403/404/429 e demais 4xx recusado;
//   5xx, timeout, rede: incerto — pode ter sido pedido.

import { limpaTexto, leRetryAfter, type ConfigNotaas } from './notaas.ts';
import { recusaAmbiente } from './ambiente-nfe.ts';

export const PRAZO_CANCELAMENTO_MS = 24 * 60 * 60_000;
export const ESPERA_NOVO_PEDIDO_MS = 10 * 60_000;
export const MOTIVO_MIN = 15;
export const MOTIVO_MAX = 255;
export const TIMEOUT_CANCELAMENTO_MS = 25_000;

/** Motivo limpo (espaços normalizados, sem controle) ou null se fora de 15–255. */
export function normalizaMotivoCancelamento(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const limpo = v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return limpo.length >= MOTIVO_MIN && limpo.length <= MOTIVO_MAX ? limpo : null;
}

export interface DocParaCancelamento {
  status: string;
  ambiente: string;
  invoiceId: string | null;
  chaveAcesso: string | null;
  emitidaEm: Date | string | null;
  cancelamentoSolicitadoEm: Date | string | null;
}

export type CodigoRecusaCancelamento = 'ambiente' | 'ja_cancelada' | 'estado' | 'identificacao' | 'sem_data' | 'prazo' | 'em_andamento';

const ms = (v: Date | string | null) => (v === null ? null : new Date(v).getTime());

/** Fim do prazo legal (ISO) ou null se a data de autorização é desconhecida. */
export function prazoCancelamento(emitidaEm: Date | string | null): Date | null {
  const t = ms(emitidaEm);
  return t === null || Number.isNaN(t) ? null : new Date(t + PRAZO_CANCELAMENTO_MS);
}

/**
 * Por que o documento não pode ser cancelado agora (null = pode).
 * `producaoLiberada` = trava NFE_PRODUCAO_AUTORIZADA do lado de quem confere.
 */
export function recusaCancelamento(
  doc: DocParaCancelamento,
  agora = Date.now(),
  producaoLiberada = false,
): { codigo: CodigoRecusaCancelamento; mensagem: string } | null {
  const recusaAmb = recusaAmbiente(doc.ambiente, producaoLiberada);
  if (recusaAmb) return { codigo: 'ambiente', mensagem: recusaAmb };
  if (doc.status === 'cancelled') return { codigo: 'ja_cancelada', mensagem: 'A NF-e já está cancelada.' };
  if (doc.status !== 'issued') return { codigo: 'estado', mensagem: 'Só NF-e autorizada pode ser cancelada.' };
  if (!doc.invoiceId || !doc.chaveAcesso) {
    return { codigo: 'identificacao', mensagem: 'NF-e sem identificação completa da Notaas. Use "Consultar status".' };
  }
  const prazo = prazoCancelamento(doc.emitidaEm);
  if (!prazo) return { codigo: 'sem_data', mensagem: 'Data de autorização desconhecida. Use "Consultar status" antes de cancelar.' };
  if (agora > prazo.getTime()) {
    return { codigo: 'prazo', mensagem: 'O prazo legal de cancelamento (24 horas após a autorização) já terminou.' };
  }
  const pedido = ms(doc.cancelamentoSolicitadoEm);
  if (pedido !== null && agora - pedido < ESPERA_NOVO_PEDIDO_MS) {
    return { codigo: 'em_andamento', mensagem: 'Cancelamento já solicitado; aguarde a resposta da SEFAZ e use "Consultar status".' };
  }
  return null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PedidoCancelamento { documentoId: string; motivo: string; usuarioId: string }

/** Corpo aceito: exatamente { documentoId, motivo, usuarioId }. */
export function lePedidoCancelamento(corpo: unknown): PedidoCancelamento | null {
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) return null;
  const c = corpo as Record<string, unknown>;
  if (Object.keys(c).sort().join(',') !== 'documentoId,motivo,usuarioId') return null;
  if (typeof c.documentoId !== 'string' || !UUID.test(c.documentoId)) return null;
  if (typeof c.usuarioId !== 'string' || !c.usuarioId || c.usuarioId.length > 100) return null;
  const motivo = normalizaMotivoCancelamento(c.motivo);
  if (!motivo) return null;
  return { documentoId: c.documentoId.toLowerCase(), motivo, usuarioId: c.usuarioId };
}

export type ResultadoCancelamentoNotaas =
  | { tipo: 'aceito'; httpStatus: number }
  | { tipo: 'recusado'; httpStatus: number; codigo: string | null; mensagem: string; retryAfterSegundos: number | null }
  | { tipo: 'incerto'; motivo: 'timeout' | 'erro_servidor' | 'resposta_inesperada'; httpStatus: number | null; mensagem: string };

/** Interpreta a resposta HTTP de POST /nfe/cancelar. Pura: testável sem rede. */
export function interpretaCancelamento(httpStatus: number, corpoTexto: string, retryAfter: string | null, segredos: string[] = []): ResultadoCancelamentoNotaas {
  if (httpStatus >= 200 && httpStatus < 300) return { tipo: 'aceito', httpStatus };
  if (httpStatus >= 400 && httpStatus < 500) {
    let codigo: string | null = null;
    let mensagem: string | null = null;
    try {
      const c = JSON.parse(corpoTexto) as { error?: { code?: unknown; message?: unknown } | string; message?: unknown };
      const e = c?.error;
      if (typeof e === 'string') mensagem = e;
      else if (e && typeof e === 'object') {
        if (typeof e.code === 'string') codigo = e.code;
        if (typeof e.message === 'string') mensagem = e.message;
      }
      if (!mensagem && typeof c?.message === 'string') mensagem = c.message;
    } catch {
      // corpo ilegível: fica a mensagem genérica
    }
    const generica =
      httpStatus === 401 || httpStatus === 403 ? 'A Notaas recusou a autenticação/autorização do projeto.'
        : httpStatus === 404 ? 'A Notaas não encontrou esta nota.'
          : httpStatus === 429 ? 'Limite de requisições da Notaas; tente de novo em instantes.'
            : `A Notaas recusou o cancelamento (HTTP ${httpStatus}).`;
    return {
      tipo: 'recusado',
      httpStatus,
      codigo: codigo ? limpaTexto(codigo, segredos, 60) : null,
      mensagem: limpaTexto(httpStatus === 401 || httpStatus === 403 ? generica : mensagem ?? generica, segredos),
      retryAfterSegundos: httpStatus === 429 ? leRetryAfter(retryAfter) : null,
    };
  }
  return { tipo: 'incerto', motivo: 'erro_servidor', httpStatus, mensagem: `A Notaas respondeu HTTP ${httpStatus}.` };
}

/** POST {baseUrl}/nfe/cancelar. Nunca repete a chamada. */
export async function cancelarNaNotaas(cfg: ConfigNotaas, invoiceId: string, motivo: string): Promise<ResultadoCancelamentoNotaas> {
  const f = cfg.fetch ?? fetch;
  const url = `${cfg.baseUrl.replace(/\/+$/, '')}/nfe/cancelar`;
  const controle = new AbortController();
  const timer = setTimeout(() => controle.abort(), cfg.timeoutMs);
  try {
    const resp = await f(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'x-api-key': cfg.apiKey },
      body: JSON.stringify({ invoiceId, motivo }),
      signal: controle.signal,
    });
    const texto = await resp.text();
    return interpretaCancelamento(resp.status, texto, resp.headers.get('retry-after'), [cfg.apiKey]);
  } catch (err) {
    const abortado = controle.signal.aborted || (err as { name?: string })?.name === 'AbortError';
    return abortado
      ? { tipo: 'incerto', motivo: 'timeout', httpStatus: null, mensagem: `Sem resposta da Notaas em ${cfg.timeoutMs} ms.` }
      : { tipo: 'incerto', motivo: 'resposta_inesperada', httpStatus: null, mensagem: 'Falha de comunicação com a Notaas.' };
  } finally {
    clearTimeout(timer);
  }
}
