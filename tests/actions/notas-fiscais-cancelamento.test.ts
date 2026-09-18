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

const getSessionMock = vi.fn();

vi.mock('@/lib/auth/server', () => ({
  auth: { api: { getSession: (...args: unknown[]) => getSessionMock(...args) } },
}));

const SESSAO_VALIDA = {
  user: {
    id: 'u1111111-1111-1111-1111-111111111111',
    name: 'Operadora Fiscal',
    email: 'fiscal@tiinformatica.com.br',
  },
};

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
    getSessionMock.mockClear();
    getSessionMock.mockResolvedValue(SESSAO_VALIDA);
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

  // C11b: o Base ERP já aceitou o cancelamento quando a gravação do STATUS
  // local falha depois — o erro precisa nomear o pedido do Base ERP.
  it('C11b: quando o Base ERP aceita o cancelamento mas o UPDATE do status falha, o erro nomeia o pedido do Base ERP', async () => {
    notaUpdateMock.mockRejectedValue(new Error('conexão com o banco perdida'));

    const resultado = await cancelarNfeAction(NOTA_AUTORIZADA.id, MOTIVO_VALIDO);

    expect(resultado.success).toBe(false);
    expect(resultado.error).toMatch(/BSO-999/);
    expect(resultado.error).toMatch(/foi aceito pelo Base ERP/);
    expect(resultado.error).toMatch(/não foi possível gravar o novo status/);
    expect(cancelarNfeMock).toHaveBeenCalledTimes(1);
    // A falha é no UPDATE — o INSERT de auditoria nem chega a rodar.
    expect(auditInsertMock).not.toHaveBeenCalled();
  });

  // Reviewer round 1, Minor #2: uma falha SÓ na gravação de auditoria (o
  // UPDATE do status teve sucesso) é uma situação diferente para o operador
  // — o status já está correto, só a auditoria (§21/§32) ficou faltando. A
  // mensagem não pode ser a mesma do caso acima, que manda "verificar antes
  // de tentar de novo" como se o status estivesse incerto.
  it('C11b: quando só o INSERT de auditoria falha (status já gravado), a mensagem distingue do caso de status incerto', async () => {
    auditInsertMock.mockRejectedValue(new Error('conexão com o banco perdida'));

    const resultado = await cancelarNfeAction(NOTA_AUTORIZADA.id, MOTIVO_VALIDO);

    expect(resultado.success).toBe(false);
    expect(resultado.error).toMatch(/BSO-999/);
    // O status já foi gravado — a mensagem não pode dizer para reconciliar
    // o status ou reenviar o cancelamento.
    expect(resultado.error).toMatch(/status já foi gravado/);
    expect(resultado.error).toMatch(/NÃO repita o cancelamento/);
    expect(resultado.error).not.toMatch(/não foi possível gravar o novo status/);
    // O UPDATE do status realmente aconteceu antes do INSERT falhar.
    expect(notaUpdateMock).toHaveBeenCalledTimes(1);
  });

  // C27 (correção de review): a máquina de estados NÃO protege a janela em
  // que o Base ERP aceitou o cancelamento mas o UPDATE do status falhou —
  // essa proteção dependeria exatamente da escrita que falhou. Uma segunda
  // chamada, feita depois que a gravação volta a funcionar, reenvia
  // `cancelarNfe` ao Base ERP pela segunda vez. Este teste fixa o
  // comportamento REAL (risco residual aceito), não uma proteção que não
  // existe — ver C25/C27 no relatório da Tarefa 7.
  it('C27: janela residual — falha no UPDATE após o Base ERP aceitar faz uma segunda chamada REENVIAR o cancelamento', async () => {
    notaUpdateMock.mockRejectedValueOnce(new Error('conexão com o banco perdida'));

    const primeiraTentativa = await cancelarNfeAction(
      NOTA_AUTORIZADA.id,
      MOTIVO_VALIDO,
    );
    expect(primeiraTentativa.success).toBe(false);

    // A nota nunca saiu de NFE_AUTHORIZED no banco real, porque o UPDATE da
    // primeira tentativa falhou — o mock de select continua devolvendo o
    // mesmo status (nada no setup precisa mudar: é exatamente isso que
    // reproduz o banco real neste cenário).
    const segundaTentativa = await cancelarNfeAction(
      NOTA_AUTORIZADA.id,
      MOTIVO_VALIDO,
    );

    expect(segundaTentativa.success).toBe(true);
    // A garantia que NÃO existe: nada aqui impediu a segunda chamada de
    // acionar o Base ERP de novo para o mesmo cancelamento.
    expect(cancelarNfeMock).toHaveBeenCalledTimes(2);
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
    getSessionMock.mockClear();
    getSessionMock.mockResolvedValue(SESSAO_VALIDA);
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

  // C11b: mesma garantia da action de cancelamento, do lado do UPDATE de
  // status na reemissão.
  it('C11b: quando o Base ERP aceita a reemissão mas o UPDATE do status falha, o erro nomeia o pedido do Base ERP', async () => {
    notaUpdateMock.mockRejectedValue(new Error('conexão com o banco perdida'));

    const resultado = await reemitirNfeAction(NOTA_ERRO.id);

    expect(resultado.success).toBe(false);
    expect(resultado.error).toMatch(/BSO-888/);
    expect(resultado.error).toMatch(/foi aceita pelo Base ERP/);
    expect(resultado.error).toMatch(/não foi possível gravar o novo status/);
    expect(reemitirNfeMock).toHaveBeenCalledTimes(1);
    expect(auditInsertMock).not.toHaveBeenCalled();
  });

  // Reviewer round 1, Minor #2 — lado da reemissão: falha só na auditoria
  // (status já gravado) precisa de mensagem distinta da falha de status.
  it('C11b: quando só o INSERT de auditoria falha (status já gravado), a mensagem distingue do caso de status incerto', async () => {
    auditInsertMock.mockRejectedValue(new Error('conexão com o banco perdida'));

    const resultado = await reemitirNfeAction(NOTA_ERRO.id);

    expect(resultado.success).toBe(false);
    expect(resultado.error).toMatch(/BSO-888/);
    expect(resultado.error).toMatch(/status já foi gravado/);
    expect(resultado.error).toMatch(/NÃO repita a reemissão/);
    expect(resultado.error).not.toMatch(/não foi possível gravar o novo status/);
    expect(notaUpdateMock).toHaveBeenCalledTimes(1);
  });

  // C27 (correção de review) — lado da reemissão: mesma janela residual da
  // action de cancelamento. Fixa o comportamento real, não uma proteção que
  // não existe.
  it('C27: janela residual — falha no UPDATE após o Base ERP aceitar faz uma segunda chamada REENVIAR a reemissão', async () => {
    notaUpdateMock.mockRejectedValueOnce(new Error('conexão com o banco perdida'));

    const primeiraTentativa = await reemitirNfeAction(NOTA_ERRO.id);
    expect(primeiraTentativa.success).toBe(false);

    // A nota nunca saiu de NFE_ERROR no banco real — o UPDATE da primeira
    // tentativa falhou, então o mock de select segue devolvendo o mesmo
    // status, reproduzindo o banco real neste cenário.
    const segundaTentativa = await reemitirNfeAction(NOTA_ERRO.id);

    expect(segundaTentativa.success).toBe(true);
    expect(reemitirNfeMock).toHaveBeenCalledTimes(2);
  });
});

// ══ I-2 ═══════════════════════════════════════════════════════
// As duas actions mandam documento fiscal irreversível para a SEFAZ e não
// checavam autenticação nenhuma: o único portão era o `getSessionCookie` do
// middleware, que a própria Better-Auth documenta como "does not validate it…
// anyone can manually create a cookie to bypass it".
describe('I-2: cancelar e reemitir exigem sessão validada', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSessionMock.mockResolvedValue(null);
  });

  it('cancelarNfeAction recusa sem sessão, antes de ler a nota e de falar com o Base ERP', async () => {
    const resultado = await cancelarNfeAction('nota-1', MOTIVO_VALIDO);

    expect(resultado.success).toBe(false);
    expect(resultado.error).toMatch(/sessão/i);
    expect(notaSelectMock).not.toHaveBeenCalled();
    expect(cancelarNfeMock).not.toHaveBeenCalled();
    expect(notaUpdateMock).not.toHaveBeenCalled();
    expect(auditInsertMock).not.toHaveBeenCalled();
  });

  it('reemitirNfeAction recusa sem sessão, antes de ler a nota e de falar com o Base ERP', async () => {
    const resultado = await reemitirNfeAction('nota-1');

    expect(resultado.success).toBe(false);
    expect(resultado.error).toMatch(/sessão/i);
    expect(notaSelectMock).not.toHaveBeenCalled();
    expect(reemitirNfeMock).not.toHaveBeenCalled();
    expect(notaUpdateMock).not.toHaveBeenCalled();
  });

  it('as duas nunca lançam para a UI: a recusa é { success: false, error }', async () => {
    getSessionMock.mockRejectedValue(new Error('banco de sessão fora do ar'));

    await expect(cancelarNfeAction('nota-1', MOTIVO_VALIDO)).resolves.toEqual({
      success: false,
      error: expect.stringMatching(/sessão/i),
    });
    await expect(reemitirNfeAction('nota-1')).resolves.toEqual({
      success: false,
      error: expect.stringMatching(/sessão/i),
    });
  });

  it('com sessão válida, a auditoria registra o usuário real', async () => {
    getSessionMock.mockResolvedValue(SESSAO_VALIDA);
    notaSelectMock.mockResolvedValue([
      {
        id: 'nota-1111-1111-1111-111111111111',
        status: 'NFE_AUTHORIZED',
        baseSalesOrderId: 'BSO-999',
        erroMensagem: null,
      },
    ]);
    cancelarNfeMock.mockResolvedValue({ status: 'CANCEL_REQUESTED' });
    notaUpdateMock.mockResolvedValue(undefined);
    auditInsertMock.mockResolvedValue(undefined);

    const resultado = await cancelarNfeAction('nota-1', MOTIVO_VALIDO);

    expect(resultado.success).toBe(true);
    const auditoria = auditInsertMock.mock.calls[0][0];
    expect(auditoria.userId).toBe(SESSAO_VALIDA.user.id);
    expect(auditoria.userName).toBe('Operadora Fiscal');
    expect(auditoria.userName).not.toBe('Sistema / Usuário');
  });
});
