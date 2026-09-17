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
