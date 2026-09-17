// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const selectMock = vi.fn();
const updateMock = vi.fn();

vi.mock('@/lib/db/client', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({ limit: () => selectMock() }),
      }),
    }),
    update: () => ({
      set: () => ({ where: () => updateMock() }),
    }),
  },
}));

import {
  sincronizarProduto,
  ProdutoSemNcmError,
} from '@/lib/integrations/base-erp/products';

const PRODUTO_BASE = {
  id: 'p1111111-1111-1111-1111-111111111111',
  codigo: 7,
  descricao: 'Notebook Dell Inspiron 15',
  unidadeMedida: 'UND',
  precoVenda: '3450.00',
  ncm: '84713012',
  baseProductId: null as string | null,
};

describe('sincronizarProduto', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    Object.assign(process.env, {
      BASE_ERP_BASE_URL: 'https://api-sandbox.baseerp.com.br',
      BASE_ERP_API_KEY: 'chave-de-teste',
      BASE_WEBHOOK_TOKEN: 'token-de-teste',
    });
    updateMock.mockResolvedValue(undefined);
  });

  // T02 do §34
  it('cria o produto com NCM e devolve o id', async () => {
    selectMock.mockResolvedValue([PRODUTO_BASE]);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 1234567890 }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const baseId = await sincronizarProduto(PRODUTO_BASE.id);

    expect(baseId).toBe('1234567890');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.ncm).toBe('84713012');
    expect(body.code).toBe('PROD-7');
    expect(body.unit).toBe('UND');
    // numeric do Drizzle vem como string; a API espera number
    expect(body.salePrice).toBe(3450);
  });

  it('não chama a API quando o produto já tem baseProductId', async () => {
    selectMock.mockResolvedValue([
      { ...PRODUTO_BASE, baseProductId: '1234567890' },
    ]);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await sincronizarProduto(PRODUTO_BASE.id);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('recusa produto sem NCM antes de chamar a API', async () => {
    selectMock.mockResolvedValue([{ ...PRODUTO_BASE, ncm: null }]);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(sincronizarProduto(PRODUTO_BASE.id)).rejects.toBeInstanceOf(
      ProdutoSemNcmError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('recusa NCM que não tem 8 dígitos', async () => {
    selectMock.mockResolvedValue([{ ...PRODUTO_BASE, ncm: '8471' }]);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(sincronizarProduto(PRODUTO_BASE.id)).rejects.toBeInstanceOf(
      ProdutoSemNcmError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('recusa NCM fictício 00000000', async () => {
    selectMock.mockResolvedValue([{ ...PRODUTO_BASE, ncm: '00000000' }]);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(sincronizarProduto(PRODUTO_BASE.id)).rejects.toBeInstanceOf(
      ProdutoSemNcmError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejeita quando o Base ERP responde 2xx sem id', async () => {
    selectMock.mockResolvedValue([PRODUTO_BASE]);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({}), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    // vi.restoreAllMocks() não zera o histórico de chamadas de um vi.fn()
    // simples (só afeta spies de vi.spyOn) — limpa aqui para o assert abaixo
    // não herdar chamadas de um teste anterior.
    updateMock.mockClear();

    await expect(sincronizarProduto(PRODUTO_BASE.id)).rejects.toThrow(
      /não devolveu um id/i,
    );
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('avisa com o id remoto quando a gravação local falha após criar no Base ERP', async () => {
    selectMock.mockResolvedValue([PRODUTO_BASE]);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 1234567890 }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    updateMock.mockRejectedValue(new Error('conexão perdida'));

    await expect(sincronizarProduto(PRODUTO_BASE.id)).rejects.toThrow(
      /1234567890/,
    );
  });
});
