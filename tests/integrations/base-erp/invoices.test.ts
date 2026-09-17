// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  emitirNfe,
  podeTransicionar,
  cancelarNfe,
} from '@/lib/integrations/base-erp/invoices';

describe('emitirNfe', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    Object.assign(process.env, {
      BASE_ERP_BASE_URL: 'https://api-sandbox.baseerp.com.br',
      BASE_ERP_API_KEY: 'chave-de-teste',
      BASE_WEBHOOK_TOKEN: 'token-de-teste',
    });
  });

  // T05 do §34
  it('chama o endpoint de emissão com type 55', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: 'PROCESSING' }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await emitirNfe('10040055');

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      'https://api-sandbox.baseerp.com.br/api/v1/salesOrders/10040055/invoice',
    );
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ type: '55' });
  });
});

describe('podeTransicionar', () => {
  it('permite o caminho feliz do fluxo fiscal', () => {
    expect(podeTransicionar('DRAFT', 'ORDER_CREATED')).toBe(true);
    expect(podeTransicionar('ORDER_CREATED', 'NFE_REQUESTED')).toBe(true);
    expect(podeTransicionar('NFE_REQUESTED', 'NFE_PROCESSING')).toBe(true);
    expect(podeTransicionar('NFE_PROCESSING', 'NFE_AUTHORIZED')).toBe(true);
    expect(podeTransicionar('NFE_PROCESSING', 'NFE_ERROR')).toBe(true);
  });

  it('bloqueia pular direto de DRAFT para autorizada', () => {
    expect(podeTransicionar('DRAFT', 'NFE_AUTHORIZED')).toBe(false);
  });

  it('bloqueia reabrir uma nota cancelada', () => {
    expect(podeTransicionar('NFE_CANCELLED', 'NFE_REQUESTED')).toBe(false);
  });

  it('permite reemissão a partir de erro', () => {
    expect(podeTransicionar('NFE_ERROR', 'NFE_REQUESTED')).toBe(true);
  });

  it('permite cancelamento só a partir de autorizada', () => {
    expect(podeTransicionar('NFE_AUTHORIZED', 'NFE_CANCEL_REQUESTED')).toBe(
      true,
    );
    expect(podeTransicionar('NFE_PROCESSING', 'NFE_CANCEL_REQUESTED')).toBe(
      false,
    );
  });
});

// C5: `cancelarNfe` já existia desde a Tarefa 5 (com a validação de 15
// caracteres incluída) — os dois casos abaixo são cobertura de regressão,
// não um RED→GREEN novo. Rodaram verdes na primeira execução.
describe('cancelarNfe', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    Object.assign(process.env, {
      BASE_ERP_BASE_URL: 'https://api-sandbox.baseerp.com.br',
      BASE_ERP_API_KEY: 'chave-de-teste',
      BASE_WEBHOOK_TOKEN: 'token-de-teste',
    });
  });

  it('recusa motivo com menos de 15 caracteres sem chamar a API', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(cancelarNfe('10040055', 'errei')).rejects.toThrow(
      /15 caracteres/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('usa PUT em invoiceCancel com o motivo', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await cancelarNfe('10040055', 'Cliente desistiu da compra antes da entrega');

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('/api/v1/salesOrders/10040055/invoiceCancel');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body).reason).toBe(
      'Cliente desistiu da compra antes da entrega',
    );
  });
});
