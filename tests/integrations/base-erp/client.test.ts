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
    // mockImplementation em vez de mockResolvedValue: cada chamada a
    // baseRequest precisa de uma Response própria, já que o corpo de uma
    // Response só pode ser lido uma vez. Este teste chama baseRequest duas
    // vezes — reusar a mesma instância faria a 2ª leitura falhar.
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockImplementation(
          async () => new Response('Unauthorized', { status: 401 }),
        ),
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
    // mockImplementation: baseRequest faz 3 tentativas contra este mock, cada
    // uma lendo o corpo da resposta. Uma única instância de Response
    // reutilizada nas 3 chamadas falharia a leitura a partir da 2ª tentativa.
    const fetchMock = vi
      .fn()
      .mockImplementation(async () => new Response('', { status: 502 }));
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
