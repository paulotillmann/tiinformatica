// @vitest-environment node
//
// Etapa 7 — regras PURAS do cancelamento (_shared/nfe-cancelamento.ts), as
// mesmas na Edge nfe-cancelar e no Next: motivo, prazo legal de 24 h, estado,
// pedido em andamento, corpo aceito e leitura da resposta da Notaas.

import { describe, it, expect } from 'vitest';
import {
  ESPERA_NOVO_PEDIDO_MS,
  PRAZO_CANCELAMENTO_MS,
  cancelarNaNotaas,
  interpretaCancelamento,
  lePedidoCancelamento,
  normalizaMotivoCancelamento,
  prazoCancelamento,
  recusaCancelamento,
  type DocParaCancelamento,
} from '@/supabase/functions/_shared/nfe-cancelamento';

const AUTORIZADA = '2026-11-06T12:00:00-03:00';
const T0 = new Date(AUTORIZADA).getTime();
const doc = (extra: Partial<DocParaCancelamento> = {}): DocParaCancelamento => ({
  status: 'issued', ambiente: 'homologacao', invoiceId: 'inv-1', chaveAcesso: '3'.repeat(44),
  emitidaEm: AUTORIZADA, cancelamentoSolicitadoEm: null, ...extra,
});
const MOTIVO = 'Venda desfeita a pedido do cliente';
const UUID = '00000000-0000-4000-8000-0000000000c1';

describe('motivo (xJust)', () => {
  it('15 a 255 caracteres depois de limpar espaços e controles', () => {
    expect(normalizaMotivoCancelamento('  Venda   desfeita\n pelo cliente ')).toBe('Venda desfeita pelo cliente');
    expect(normalizaMotivoCancelamento('a'.repeat(15))).toBe('a'.repeat(15));
    expect(normalizaMotivoCancelamento('a'.repeat(14))).toBeNull();
    expect(normalizaMotivoCancelamento('a'.repeat(255))).toHaveLength(255);
    expect(normalizaMotivoCancelamento('a'.repeat(256))).toBeNull();
    expect(normalizaMotivoCancelamento('              x              ')).toBeNull();
    expect(normalizaMotivoCancelamento(null)).toBeNull();
    expect(normalizaMotivoCancelamento(123)).toBeNull();
  });
});

describe('prazo legal e estado', () => {
  it('prazo = autorização + 24 h', () => {
    expect(prazoCancelamento(AUTORIZADA)?.getTime()).toBe(T0 + PRAZO_CANCELAMENTO_MS);
    expect(prazoCancelamento(null)).toBeNull();
  });

  it('dentro do prazo: pode; um milissegundo depois: não', () => {
    expect(recusaCancelamento(doc(), T0 + 60_000)).toBeNull();
    expect(recusaCancelamento(doc(), T0 + PRAZO_CANCELAMENTO_MS)).toBeNull();
    expect(recusaCancelamento(doc(), T0 + PRAZO_CANCELAMENTO_MS + 1)?.codigo).toBe('prazo');
  });

  it.each([
    [{ ambiente: 'producao' }, 'ambiente'],
    [{ status: 'cancelled' }, 'ja_cancelada'],
    [{ status: 'queued' }, 'estado'],
    [{ status: 'error' }, 'estado'],
    [{ invoiceId: null }, 'identificacao'],
    [{ chaveAcesso: null }, 'identificacao'],
    [{ emitidaEm: null }, 'sem_data'],
  ] as [Partial<DocParaCancelamento>, string][])('%o → %s', (extra, codigo) => {
    expect(recusaCancelamento(doc(extra), T0 + 60_000)?.codigo).toBe(codigo);
  });

  it('pedido em andamento bloqueia por 10 min; depois, pode repetir', () => {
    const pedido = new Date(T0 + 60_000).toISOString();
    expect(recusaCancelamento(doc({ cancelamentoSolicitadoEm: pedido }), T0 + 120_000)?.codigo).toBe('em_andamento');
    expect(recusaCancelamento(doc({ cancelamentoSolicitadoEm: pedido }), T0 + 60_000 + ESPERA_NOVO_PEDIDO_MS)).toBeNull();
  });
});

describe('corpo aceito pela Edge', () => {
  it('exatamente { documentoId, motivo, usuarioId }', () => {
    expect(lePedidoCancelamento({ documentoId: UUID.toUpperCase(), motivo: `  ${MOTIVO} `, usuarioId: 'u-1' }))
      .toEqual({ documentoId: UUID, motivo: MOTIVO, usuarioId: 'u-1' });
    expect(lePedidoCancelamento({ documentoId: UUID, motivo: MOTIVO, usuarioId: 'u-1', invoiceId: 'x' })).toBeNull();
    expect(lePedidoCancelamento({ documentoId: UUID, motivo: 'curto', usuarioId: 'u-1' })).toBeNull();
    expect(lePedidoCancelamento({ documentoId: 'nao-uuid', motivo: MOTIVO, usuarioId: 'u-1' })).toBeNull();
    expect(lePedidoCancelamento({ documentoId: UUID, motivo: MOTIVO, usuarioId: '' })).toBeNull();
    expect(lePedidoCancelamento([UUID])).toBeNull();
  });
});

describe('resposta de POST /nfe/cancelar', () => {
  it('2xx → aceito', () => {
    expect(interpretaCancelamento(202, '{"invoiceId":"x"}', null)).toEqual({ tipo: 'aceito', httpStatus: 202 });
  });

  it('422 → recusado com a mensagem da Notaas (sem segredo)', () => {
    const r = interpretaCancelamento(422, '{"error":{"message":"Prazo de cancelamento superior ao previsto na Legislação ntaas_abc123"}}', null, []);
    expect(r).toMatchObject({ tipo: 'recusado', httpStatus: 422, mensagem: 'Prazo de cancelamento superior ao previsto na Legislação ntaas_[redacted]' });
  });

  it('401/403 → mensagem genérica (nunca ecoa a chave)', () => {
    const r = interpretaCancelamento(401, '{"error":{"message":"x-api-key inválida: ntaas_segredo"}}', null, ['ntaas_segredo']);
    expect(r).toMatchObject({ tipo: 'recusado', mensagem: 'A Notaas recusou a autenticação/autorização do projeto.' });
    expect(JSON.stringify(r)).not.toContain('segredo');
  });

  it('429 → recusado com Retry-After', () => {
    expect(interpretaCancelamento(429, '', '30')).toMatchObject({ tipo: 'recusado', retryAfterSegundos: 30 });
  });

  it('5xx → incerto (pode ter sido pedido)', () => {
    expect(interpretaCancelamento(500, '', null)).toMatchObject({ tipo: 'incerto', motivo: 'erro_servidor' });
    expect(interpretaCancelamento(503, 'Service Unavailable', null)).toMatchObject({ tipo: 'incerto' });
  });

  it('cancelarNaNotaas: corpo { invoiceId, motivo }, x-api-key, uma chamada; timeout → incerto', async () => {
    const chamadas: Array<{ url: string; init: RequestInit }> = [];
    const ok = await cancelarNaNotaas(
      { baseUrl: 'http://notaas.local/api/v1/', apiKey: 'k', timeoutMs: 1000, fetch: (async (url: string, init: RequestInit) => { chamadas.push({ url, init }); return new Response('{}', { status: 202 }); }) as unknown as typeof fetch },
      'inv-1', MOTIVO,
    );
    expect(ok).toEqual({ tipo: 'aceito', httpStatus: 202 });
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0].url).toBe('http://notaas.local/api/v1/nfe/cancelar');
    expect(JSON.parse(String(chamadas[0].init.body))).toEqual({ invoiceId: 'inv-1', motivo: MOTIVO });
    expect((chamadas[0].init.headers as Record<string, string>)['x-api-key']).toBe('k');

    const lento = await cancelarNaNotaas(
      { baseUrl: 'http://x', apiKey: 'k', timeoutMs: 20, fetch: ((_u: string, init: RequestInit) => new Promise((_, rej) => init.signal!.addEventListener('abort', () => rej(Object.assign(new Error('abort'), { name: 'AbortError' }))))) as unknown as typeof fetch },
      'inv-1', MOTIVO,
    );
    expect(lento).toMatchObject({ tipo: 'incerto', motivo: 'timeout' });
  });
});
