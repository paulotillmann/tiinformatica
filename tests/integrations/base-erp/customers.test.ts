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
  sincronizarCliente,
  ClienteSemCpfCnpjError,
} from '@/lib/integrations/base-erp/customers';

const CLIENTE_BASE = {
  id: 'c1111111-1111-1111-1111-111111111111',
  codigo: 42,
  nomeRazaoSocial: 'TechSul Soluções em TI Ltda',
  cpfCnpj: '14.285.901/0001-44',
  email: 'contato@techsul.com.br',
  celular: '(34) 99999-9999',
  baseCustomerId: null as string | null,
};

describe('sincronizarCliente', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    Object.assign(process.env, {
      BASE_ERP_BASE_URL: 'https://api-sandbox.baseerp.com.br',
      BASE_ERP_API_KEY: 'chave-de-teste',
      BASE_WEBHOOK_TOKEN: 'token-de-teste',
    });
    updateMock.mockResolvedValue(undefined);
  });

  // T01 do §34
  it('cria o cliente no Base ERP e devolve o id', async () => {
    selectMock.mockResolvedValue([CLIENTE_BASE]);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 109988777 }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const baseId = await sincronizarCliente(CLIENTE_BASE.id);

    expect(baseId).toBe('109988777');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.name).toBe('TechSul Soluções em TI Ltda');
    // CPF/CNPJ vai sem máscara para a API
    expect(body.cpfCnpj).toBe('14285901000144');
    expect(body.externalReference).toBe('CLIENTE-42');
    expect(updateMock).toHaveBeenCalledTimes(1);
  });

  it('não chama a API quando o cliente já tem baseCustomerId', async () => {
    selectMock.mockResolvedValue([
      { ...CLIENTE_BASE, baseCustomerId: '109988777' },
    ]);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const baseId = await sincronizarCliente(CLIENTE_BASE.id);

    expect(baseId).toBe('109988777');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('recusa cliente sem CPF/CNPJ antes de chamar a API', async () => {
    selectMock.mockResolvedValue([{ ...CLIENTE_BASE, cpfCnpj: null }]);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(sincronizarCliente(CLIENTE_BASE.id)).rejects.toBeInstanceOf(
      ClienteSemCpfCnpjError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('erra de forma clara quando o cliente não existe', async () => {
    selectMock.mockResolvedValue([]);

    await expect(sincronizarCliente(CLIENTE_BASE.id)).rejects.toThrow(
      /não encontrado/i,
    );
  });

  it('rejeita quando o Base ERP responde 2xx sem id', async () => {
    selectMock.mockResolvedValue([CLIENTE_BASE]);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({}), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    // vi.restoreAllMocks() não zera o histórico de chamadas de um vi.fn()
    // simples (só afeta spies de vi.spyOn) — limpa aqui para o assert abaixo
    // não herdar chamadas de um teste anterior.
    updateMock.mockClear();

    await expect(sincronizarCliente(CLIENTE_BASE.id)).rejects.toThrow(
      /não devolveu um id/i,
    );
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('avisa com o id remoto quando a gravação local falha após criar no Base ERP', async () => {
    selectMock.mockResolvedValue([CLIENTE_BASE]);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 109988777 }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    updateMock.mockRejectedValue(new Error('conexão perdida'));

    await expect(sincronizarCliente(CLIENTE_BASE.id)).rejects.toThrow(
      /109988777/,
    );
  });
});
