// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Mocks no nível de fronteira das actions de cancelamento/reemissão — mesmo
 * princípio de tests/actions/notas-fiscais.test.ts (mocar na fronteira,
 * manter `podeTransicionar` real). Arquivo separado porque as consultas
 * destas duas actions têm um formato de encadeamento diferente
 * (select().from(notasFiscais).where().limit(1), sem `orderBy`) do que
 * emitirNfeAction usa para `vendas`/`notasFiscais` — reaproveitar o mock de
 * lá criaria uma colisão de dispatch por formato de chamada.
 */

const notaSelectMock = vi.fn();
const notaUpdateMock = vi.fn();
const auditInsertMock = vi.fn();

vi.mock('@/lib/db/client', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () => notaSelectMock(),
        }),
      }),
    }),
    update: () => ({
      set: (valores: unknown) => ({
        where: () => Promise.resolve(notaUpdateMock(valores)),
      }),
    }),
    insert: () => ({
      values: (valores: unknown) => Promise.resolve(auditInsertMock(valores)),
    }),
  },
}));

const cancelarNfeMock = vi.fn();
const reemitirNfeMock = vi.fn();

vi.mock('@/lib/integrations/base-erp/invoices', async (importOriginal) => {
  const real =
    await importOriginal<typeof import('@/lib/integrations/base-erp/invoices')>();
  return {
    ...real,
    // podeTransicionar/TRANSICOES_VALIDAS continuam reais: lógica de domínio
    // pura, já coberta em invoices.test.ts, e mocá-la esconderia o tipo de
    // bug que a validação de transição existe para pegar (C14).
    cancelarNfe: (...args: unknown[]) => cancelarNfeMock(...args),
    reemitirNfe: (...args: unknown[]) => reemitirNfeMock(...args),
  };
});

vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth/server', () => ({
  auth: { api: { getSession: vi.fn().mockResolvedValue(null) } },
}));

import { cancelarNfeAction, reemitirNfeAction } from '@/app/actions/notas-fiscais';

const MOTIVO_VALIDO = 'Cliente desistiu da compra antes da entrega';

describe('cancelarNfeAction', () => {
  const NOTA_AUTORIZADA = {
    id: 'nota-1111-1111-1111-111111111111',
    status: 'NFE_AUTHORIZED',
    baseSalesOrderId: 'BSO-999',
    erroMensagem: null,
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    // vi.restoreAllMocks() não zera o histórico de chamadas de vi.fn()
    // simples (C10) — limpa explicitamente os mocks usados para contar chamadas.
    notaSelectMock.mockClear();
    notaUpdateMock.mockClear();
    auditInsertMock.mockClear();
    cancelarNfeMock.mockClear();
    reemitirNfeMock.mockClear();

    notaSelectMock.mockResolvedValue([NOTA_AUTORIZADA]);
    notaUpdateMock.mockResolvedValue(undefined);
    auditInsertMock.mockResolvedValue(undefined);
    cancelarNfeMock.mockResolvedValue({ status: 'OK' });
  });

  it('recusa motivo com menos de 15 caracteres sem consultar o banco nem chamar o Base ERP', async () => {
    const resultado = await cancelarNfeAction(NOTA_AUTORIZADA.id, 'errei');

    expect(resultado).toEqual({
      success: false,
      error: 'O motivo do cancelamento precisa ter pelo menos 15 caracteres.',
    });
    expect(notaSelectMock).not.toHaveBeenCalled();
    expect(cancelarNfeMock).not.toHaveBeenCalled();
  });

  it('recusa quando a nota não é encontrada', async () => {
    notaSelectMock.mockResolvedValue([]);

    const resultado = await cancelarNfeAction('nota-inexistente', MOTIVO_VALIDO);

    expect(resultado).toEqual({
      success: false,
      error: 'Nota fiscal não encontrada.',
    });
    expect(cancelarNfeMock).not.toHaveBeenCalled();
  });

  it('recusa cancelar nota que não está em NFE_AUTHORIZED', async () => {
    notaSelectMock.mockResolvedValue([
      { ...NOTA_AUTORIZADA, status: 'NFE_REQUESTED' },
    ]);

    const resultado = await cancelarNfeAction(NOTA_AUTORIZADA.id, MOTIVO_VALIDO);

    expect(resultado.success).toBe(false);
    expect(resultado.error).toMatch(/NFE_REQUESTED/);
    expect(cancelarNfeMock).not.toHaveBeenCalled();
    expect(notaUpdateMock).not.toHaveBeenCalled();
  });

  it('recusa cancelar nota sem pedido vinculado no Base ERP', async () => {
    notaSelectMock.mockResolvedValue([
      { ...NOTA_AUTORIZADA, baseSalesOrderId: null },
    ]);

    const resultado = await cancelarNfeAction(NOTA_AUTORIZADA.id, MOTIVO_VALIDO);

    expect(resultado).toEqual({
      success: false,
      error: 'Nota sem pedido vinculado no Base ERP.',
    });
    expect(cancelarNfeMock).not.toHaveBeenCalled();
  });

  it('caminho feliz: chama cancelarNfe, grava NFE_CANCEL_REQUESTED com motivo e audita', async () => {
    const resultado = await cancelarNfeAction(NOTA_AUTORIZADA.id, MOTIVO_VALIDO);

    expect(resultado).toEqual({ success: true });

    expect(cancelarNfeMock).toHaveBeenCalledTimes(1);
    expect(cancelarNfeMock).toHaveBeenCalledWith('BSO-999', MOTIVO_VALIDO);

    expect(notaUpdateMock).toHaveBeenCalledTimes(1);
    const valoresAtualizados = notaUpdateMock.mock.calls[0][0];
    expect(valoresAtualizados.status).toBe('NFE_CANCEL_REQUESTED');
    expect(valoresAtualizados.motivoCancelamento).toBe(MOTIVO_VALIDO);

    expect(auditInsertMock).toHaveBeenCalledTimes(1);
    expect(auditInsertMock.mock.calls[0][0].acao).toBe('NFE_CANCEL_REQUESTED');
  });

  // C25/C11b: o Base ERP já aceitou o cancelamento quando a gravação local
  // falha depois — o operador não pode ficar sem saber que o cancelamento já
  // pode estar em curso lá fora, e a action nunca deve tentar cancelar de
  // novo sozinha nesta mesma chamada.
  it('C11b: quando o Base ERP aceita o cancelamento mas a gravação local falha, o erro nomeia o pedido do Base ERP', async () => {
    notaUpdateMock.mockRejectedValue(new Error('conexão com o banco perdida'));

    const resultado = await cancelarNfeAction(NOTA_AUTORIZADA.id, MOTIVO_VALIDO);

    expect(resultado.success).toBe(false);
    expect(resultado.error).toMatch(/BSO-999/);
    expect(resultado.error).toMatch(/foi aceito pelo Base ERP/);
    expect(cancelarNfeMock).toHaveBeenCalledTimes(1);
  });
});

describe('reemitirNfeAction', () => {
  const NOTA_ERRO = {
    id: 'nota-2222-2222-2222-222222222222',
    status: 'NFE_ERROR',
    baseSalesOrderId: 'BSO-888',
    erroMensagem: 'SEFAZ rejeitou o CPF do destinatário',
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    notaSelectMock.mockClear();
    notaUpdateMock.mockClear();
    auditInsertMock.mockClear();
    cancelarNfeMock.mockClear();
    reemitirNfeMock.mockClear();

    notaSelectMock.mockResolvedValue([NOTA_ERRO]);
    notaUpdateMock.mockResolvedValue(undefined);
    auditInsertMock.mockResolvedValue(undefined);
    reemitirNfeMock.mockResolvedValue({ status: 'OK' });
  });

  it('recusa quando a nota não é encontrada', async () => {
    notaSelectMock.mockResolvedValue([]);

    const resultado = await reemitirNfeAction('nota-inexistente');

    expect(resultado).toEqual({
      success: false,
      error: 'Nota fiscal não encontrada.',
    });
    expect(reemitirNfeMock).not.toHaveBeenCalled();
  });

  it('recusa reemitir nota que não está em NFE_ERROR', async () => {
    notaSelectMock.mockResolvedValue([
      { ...NOTA_ERRO, status: 'NFE_AUTHORIZED' },
    ]);

    const resultado = await reemitirNfeAction(NOTA_ERRO.id);

    expect(resultado.success).toBe(false);
    expect(resultado.error).toMatch(/NFE_AUTHORIZED/);
    expect(reemitirNfeMock).not.toHaveBeenCalled();
  });

  it('recusa reemitir nota sem pedido vinculado no Base ERP', async () => {
    notaSelectMock.mockResolvedValue([{ ...NOTA_ERRO, baseSalesOrderId: null }]);

    const resultado = await reemitirNfeAction(NOTA_ERRO.id);

    expect(resultado).toEqual({
      success: false,
      error: 'Nota sem pedido vinculado no Base ERP.',
    });
    expect(reemitirNfeMock).not.toHaveBeenCalled();
  });

  it('caminho feliz: chama reemitirNfe, grava NFE_REQUESTED e limpa o erro anterior', async () => {
    const resultado = await reemitirNfeAction(NOTA_ERRO.id);

    expect(resultado).toEqual({ success: true });

    expect(reemitirNfeMock).toHaveBeenCalledTimes(1);
    expect(reemitirNfeMock).toHaveBeenCalledWith('BSO-888');

    expect(notaUpdateMock).toHaveBeenCalledTimes(1);
    const valoresAtualizados = notaUpdateMock.mock.calls[0][0];
    expect(valoresAtualizados.status).toBe('NFE_REQUESTED');
    expect(valoresAtualizados.erroCodigo).toBeNull();
    expect(valoresAtualizados.erroMensagem).toBeNull();

    expect(auditInsertMock).toHaveBeenCalledTimes(1);
    expect(auditInsertMock.mock.calls[0][0].acao).toBe('NFE_REISSUE_REQUESTED');
  });

  // C25/C11b: mesma garantia da action de cancelamento, do lado da reemissão.
  it('C11b: quando o Base ERP aceita a reemissão mas a gravação local falha, o erro nomeia o pedido do Base ERP', async () => {
    notaUpdateMock.mockRejectedValue(new Error('conexão com o banco perdida'));

    const resultado = await reemitirNfeAction(NOTA_ERRO.id);

    expect(resultado.success).toBe(false);
    expect(resultado.error).toMatch(/BSO-888/);
    expect(resultado.error).toMatch(/foi aceita pelo Base ERP/);
    expect(reemitirNfeMock).toHaveBeenCalledTimes(1);
  });
});
