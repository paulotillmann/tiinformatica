// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Mocks no nível de fronteira da action: `emitirNfeAction` orquestra chamadas
 * ao Base ERP (via sales-orders.ts e invoices.ts) e ao banco local. O que
 * cada uma dessas peças faz por dentro já tem cobertura própria — aqui o que
 * importa é a ORQUESTRAÇÃO, em especial a trava do C18 (nunca chamar
 * `emitirNfe` duas vezes para a mesma venda).
 *
 * `podeTransicionar` NÃO é mockada: é lógica de domínio pura, já testada em
 * invoices.test.ts, e mocá-la aqui esconderia justamente o tipo de bug que a
 * trava do C18 existe para pegar (C14 — não fingir a regra de negócio real).
 */

const vendaSelectMock = vi.fn();
const notaSelectMock = vi.fn();
const notaInsertMock = vi.fn();
const notaUpdateMock = vi.fn();
const auditInsertMock = vi.fn();

/**
 * `.limit()` direto (sem orderBy) é sempre a consulta de `vendas`; `.orderBy().limit()`
 * é sempre a consulta de `notasFiscais` — as duas únicas SELECTs que emitirNfeAction
 * faz, e têm formas de encadeamento estruturalmente diferentes. Dispatch pelo
 * MÉTODO TERMINAL chamado, não pelo nome interno da tabela (mesma convenção do
 * mock em tests/integrations/base-erp/sales-orders.test.ts).
 *
 * `.insert().values()` devolve um objeto que serve os dois usos reais do arquivo:
 * `.returning()` (insert de notasFiscais) e `await` direto sem `.returning()`
 * (insert de auditLogs, via protocolo thenable). Também dispatch pelo método
 * realmente chamado pelo código, não por identidade de tabela.
 */
vi.mock('@/lib/db/client', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () => vendaSelectMock(),
          orderBy: () => ({ limit: () => notaSelectMock() }),
        }),
      }),
    }),
    insert: () => ({
      values: (valores: unknown) => ({
        returning: () => Promise.resolve(notaInsertMock(valores)),
        then: (
          resolve: (v: unknown) => void,
          reject: (e: unknown) => void,
        ) => Promise.resolve(auditInsertMock(valores)).then(resolve, reject),
      }),
    }),
    update: () => ({
      set: (valores: unknown) => ({
        where: () => Promise.resolve(notaUpdateMock(valores)),
      }),
    }),
  },
}));

const criarPedidoVendaMock = vi.fn();
const obterOuCriarIdempotencyKeyMock = vi.fn();
const registrarResultadoMock = vi.fn();

vi.mock('@/lib/integrations/base-erp/sales-orders', () => ({
  criarPedidoVenda: (...args: unknown[]) => criarPedidoVendaMock(...args),
  obterOuCriarIdempotencyKey: (...args: unknown[]) =>
    obterOuCriarIdempotencyKeyMock(...args),
  registrarResultado: (...args: unknown[]) => registrarResultadoMock(...args),
}));

const emitirNfeMock = vi.fn();

vi.mock('@/lib/integrations/base-erp/invoices', async (importOriginal) => {
  const real =
    await importOriginal<typeof import('@/lib/integrations/base-erp/invoices')>();
  return {
    ...real,
    // podeTransicionar/TRANSICOES_VALIDAS continuam reais (ver comentário acima).
    emitirNfe: (...args: unknown[]) => emitirNfeMock(...args),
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

import { emitirNfeAction } from '@/app/actions/notas-fiscais';
import { BaseErpError } from '@/lib/integrations/base-erp/client';

const VENDA = {
  id: 'v1111111-1111-1111-1111-111111111111',
  numero: 42,
  clienteId: 'c1111111-1111-1111-1111-111111111111',
  clienteNome: 'Cliente Teste Ltda',
  valorTotal: '1500.00',
  status: 'APROVADA',
};

describe('emitirNfeAction', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    // vi.restoreAllMocks() não zera o histórico de chamadas de um vi.fn()
    // simples (só afeta spies de vi.spyOn) — limpa explicitamente os mocks
    // que os testes usam para contar chamadas (C10).
    vendaSelectMock.mockClear();
    notaSelectMock.mockClear();
    notaInsertMock.mockClear();
    notaUpdateMock.mockClear();
    auditInsertMock.mockClear();
    criarPedidoVendaMock.mockClear();
    obterOuCriarIdempotencyKeyMock.mockClear();
    registrarResultadoMock.mockClear();
    emitirNfeMock.mockClear();

    vendaSelectMock.mockResolvedValue([VENDA]);
    notaSelectMock.mockResolvedValue([]);
    criarPedidoVendaMock.mockResolvedValue('BSO-123');
    registrarResultadoMock.mockResolvedValue(undefined);
    notaUpdateMock.mockResolvedValue(undefined);
    auditInsertMock.mockResolvedValue(undefined);
    emitirNfeMock.mockResolvedValue({ status: 'PROCESSING' });
    // Eco do que foi passado a `.values()`, como um INSERT ... RETURNING real
    // faria — um valor fixo aqui testaria o próprio mock, não o código (C14).
    notaInsertMock.mockImplementation((valores) =>
      Promise.resolve([{ id: 'nota-nova-id', ...(valores as object) }]),
    );
  });

  // Caminho feliz — branch de INSERT (nenhuma nota anterior para esta venda).
  it('cria a nota (branch de insert) e emite quando é a primeira tentativa', async () => {
    obterOuCriarIdempotencyKeyMock.mockResolvedValue({
      chave: 'chave-nova',
      jaExecutada: false,
      responseAnterior: null,
      criadaAgora: true,
      status: 'PENDING',
    });

    const resultado = await emitirNfeAction(VENDA.id);

    expect(resultado.success).toBe(true);
    expect(resultado.data?.status).toBe('NFE_REQUESTED');
    expect(resultado.data?.notaId).toBe('nota-nova-id');

    expect(notaInsertMock).toHaveBeenCalledTimes(1);
    const valoresInseridos = notaInsertMock.mock.calls[0][0];
    expect(valoresInseridos.status).toBe('ORDER_CREATED');
    expect(valoresInseridos.baseSalesOrderId).toBe('BSO-123');
    expect(valoresInseridos.externalReference).toBe('VENDA-000042');

    expect(emitirNfeMock).toHaveBeenCalledTimes(1);
    expect(emitirNfeMock).toHaveBeenCalledWith('BSO-123');

    expect(registrarResultadoMock).toHaveBeenCalledTimes(1);
    expect(registrarResultadoMock.mock.calls[0][2].status).toBe('SUCCESS');

    // Uma única atualização: a que marca NFE_REQUESTED (a nota já nasceu em
    // ORDER_CREATED no próprio insert, sem precisar de um update extra).
    expect(notaUpdateMock).toHaveBeenCalledTimes(1);
    expect(notaUpdateMock.mock.calls[0][0].status).toBe('NFE_REQUESTED');

    expect(auditInsertMock).toHaveBeenCalledTimes(1);
  });

  // Caminho feliz — branch de UPDATE (retry legítimo após NFE_ERROR).
  it('reaproveita a nota existente em NFE_ERROR (branch de update) e reemite', async () => {
    notaSelectMock.mockResolvedValue([
      { id: 'nota-existente-id', status: 'NFE_ERROR' },
    ]);
    obterOuCriarIdempotencyKeyMock.mockResolvedValue({
      chave: 'chave-existente',
      jaExecutada: false,
      responseAnterior: { status: 400 },
      criadaAgora: false,
      status: 'ERROR',
    });

    const resultado = await emitirNfeAction(VENDA.id);

    expect(resultado.success).toBe(true);
    expect(resultado.data?.notaId).toBe('nota-existente-id');

    expect(notaInsertMock).not.toHaveBeenCalled();
    // Duas atualizações: reset para ORDER_CREATED e, depois, NFE_REQUESTED.
    expect(notaUpdateMock).toHaveBeenCalledTimes(2);
    expect(notaUpdateMock.mock.calls[0][0].status).toBe('ORDER_CREATED');
    expect(notaUpdateMock.mock.calls[1][0].status).toBe('NFE_REQUESTED');

    expect(emitirNfeMock).toHaveBeenCalledTimes(1);
    expect(registrarResultadoMock).toHaveBeenCalledTimes(1);
    expect(registrarResultadoMock.mock.calls[0][2].status).toBe('SUCCESS');
  });

  // C18 — cenário central do finding: retry depois que emitirNfe teve sucesso
  // mas a gravação local de NFE_REQUESTED falhou antes desta chamada.
  it('C18: quando a trava já está em SUCCESS, não chama emitirNfe de novo — só cura o status local', async () => {
    notaSelectMock.mockResolvedValue([
      { id: 'nota-presa-id', status: 'ORDER_CREATED' },
    ]);
    obterOuCriarIdempotencyKeyMock.mockResolvedValue({
      chave: 'chave-ja-sucesso',
      jaExecutada: true,
      responseAnterior: { status: 'PROCESSING' },
      criadaAgora: false,
      status: 'SUCCESS',
    });

    const resultado = await emitirNfeAction(VENDA.id);

    expect(resultado.success).toBe(true);
    expect(resultado.data?.notaId).toBe('nota-presa-id');
    expect(resultado.data?.status).toBe('NFE_REQUESTED');

    // A garantia central do C18: a emissão NÃO roda de novo, e o resultado
    // da emissão (já registrado) também não é regravado.
    expect(emitirNfeMock).not.toHaveBeenCalled();
    expect(registrarResultadoMock).not.toHaveBeenCalled();

    // Mas o status local é curado: reset para ORDER_CREATED e depois NFE_REQUESTED.
    expect(notaUpdateMock).toHaveBeenCalledTimes(2);
    expect(notaUpdateMock.mock.calls[1][0].status).toBe('NFE_REQUESTED');
    expect(auditInsertMock).toHaveBeenCalledTimes(1);
  });

  // C18 — segundo vetor: uma emissão concorrente ainda em andamento.
  it('C18: recusa sem emitir de novo quando a trava já existe em PENDING e não foi criada por esta chamada', async () => {
    obterOuCriarIdempotencyKeyMock.mockResolvedValue({
      chave: 'chave-concorrente',
      jaExecutada: false,
      responseAnterior: null,
      criadaAgora: false,
      status: 'PENDING',
    });

    const resultado = await emitirNfeAction(VENDA.id);

    expect(resultado.success).toBe(false);
    expect(resultado.error).toMatch(/em andamento/i);

    // A recusa acontece ANTES de tocar a nota: nem insere, nem atualiza —
    // isto fecha também o segundo vetor do C18 (duas primeiras-tentativas
    // concorrentes não podem as duas inserir e emitir).
    expect(notaInsertMock).not.toHaveBeenCalled();
    expect(notaUpdateMock).not.toHaveBeenCalled();
    expect(emitirNfeMock).not.toHaveBeenCalled();
    expect(registrarResultadoMock).not.toHaveBeenCalled();
  });

  // Mapeamento de erro do Base ERP: nunca lança para a UI (§19 — "não ocultar
  // o erro original" está no log; o retorno é sempre { success, error }).
  describe('mapeamento de erro do Base ERP (nunca lança para a UI)', () => {
    beforeEach(() => {
      obterOuCriarIdempotencyKeyMock.mockResolvedValue({
        chave: 'chave-nova',
        jaExecutada: false,
        responseAnterior: null,
        criadaAgora: true,
        status: 'PENDING',
      });
    });

    it('401 -> credencial inválida', async () => {
      emitirNfeMock.mockRejectedValue(
        new BaseErpError(401, { message: 'unauthorized' }, 'Base ERP respondeu 401'),
      );

      const resultado = await emitirNfeAction(VENDA.id);

      expect(resultado.success).toBe(false);
      expect(resultado.error).toMatch(/Credencial do Base ERP inválida/);
      expect(registrarResultadoMock).toHaveBeenCalledTimes(1);
      expect(registrarResultadoMock.mock.calls[0][2].status).toBe('ERROR');
    });

    it('422 -> dados da nota recusados', async () => {
      emitirNfeMock.mockRejectedValue(
        new BaseErpError(422, { erro: 'campo inválido' }, 'Base ERP respondeu 422'),
      );

      const resultado = await emitirNfeAction(VENDA.id);

      expect(resultado.success).toBe(false);
      expect(resultado.error).toMatch(/O Base ERP recusou os dados da nota/);
    });

    it('400 -> dados da nota recusados', async () => {
      emitirNfeMock.mockRejectedValue(
        new BaseErpError(400, { erro: 'payload inválido' }, 'Base ERP respondeu 400'),
      );

      const resultado = await emitirNfeAction(VENDA.id);

      expect(resultado.success).toBe(false);
      expect(resultado.error).toMatch(/O Base ERP recusou os dados da nota/);
    });

    it('409 -> emissão já em processamento', async () => {
      emitirNfeMock.mockRejectedValue(
        new BaseErpError(409, { message: 'conflict' }, 'Base ERP respondeu 409'),
      );

      const resultado = await emitirNfeAction(VENDA.id);

      expect(resultado.success).toBe(false);
      expect(resultado.error).toMatch(/Já existe uma emissão em processamento/);
    });
  });
});
