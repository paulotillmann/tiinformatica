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
/** Reconsulta do status da nota quando a guarda do I-6 bloqueia a escrita. */
const notaStatusSelectMock = vi.fn();
const notaInsertMock = vi.fn();
const notaUpdateMock = vi.fn();
const auditInsertMock = vi.fn();

/**
 * O despacho dos SELECTs é pela IDENTIDADE da tabela passada a `.from()` — a
 * mesma referência que a action importa, já que o módulo de schema não é
 * mockado (mesma técnica do mock em
 * tests/integrations/base-erp/webhook-handler.test.ts). Antes o despacho era
 * pela FORMA da cadeia (`.limit()` vs `.orderBy().limit()`), o que deixou de
 * bastar quando a correção do I-6 passou a reconsultar o status da nota com
 * `.where().limit(1)` — a mesma forma da consulta de `vendas`.
 *
 * `.where()` de um UPDATE devolve um thenable que TAMBÉM serve `.returning()`:
 * desde o I-6, a escrita de NFE_REQUESTED é condicional e o código precisa
 * saber quantas linhas foram afetadas.
 *
 * `.insert().values()` serve os dois usos reais do arquivo: `.returning()`
 * (insert de notasFiscais) e `await` direto (insert de auditLogs, via
 * protocolo thenable).
 */
vi.mock('@/lib/db/client', async () => {
  const schemaNotas = await import('@/db/schema/notas-fiscais');
  const schemaVendas = await import('@/db/schema/vendas');

  return {
    db: {
      select: () => ({
        from: (tabela: unknown) => ({
          where: () => ({
            limit: () =>
              tabela === schemaVendas.vendas
                ? vendaSelectMock()
                : notaStatusSelectMock(),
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
      update: (tabela: unknown) => ({
        set: (valores: unknown) => ({
          where: (condicao: unknown) => {
            if (tabela !== schemaNotas.notasFiscais) {
              throw new Error('update() em tabela inesperada no mock de teste');
            }
            const p = Promise.resolve(notaUpdateMock(valores, condicao));
            return Object.assign(p, {
              returning: () =>
                p.then((v) =>
                  Array.isArray(v) ? v : [{ id: 'linha', status: 'NFE_REQUESTED' }],
                ),
            });
          },
        }),
      }),
    },
  };
});

const criarPedidoVendaMock = vi.fn();
const obterOuCriarIdempotencyKeyMock = vi.fn();
const registrarResultadoMock = vi.fn();
const adquirirTravaParaRetryMock = vi.fn();

vi.mock('@/lib/integrations/base-erp/sales-orders', async (importOriginal) => {
  const real =
    await importOriginal<
      typeof import('@/lib/integrations/base-erp/sales-orders')
    >();
  return {
    // `idUtilizavel` continua real: é a guarda de id do I-7 e moá-la esconderia
    // justamente o comportamento em teste (C14).
    idUtilizavel: real.idUtilizavel,
    criarPedidoVenda: (...args: unknown[]) => criarPedidoVendaMock(...args),
    obterOuCriarIdempotencyKey: (...args: unknown[]) =>
      obterOuCriarIdempotencyKeyMock(...args),
    registrarResultado: (...args: unknown[]) => registrarResultadoMock(...args),
    adquirirTravaParaRetry: (...args: unknown[]) =>
      adquirirTravaParaRetryMock(...args),
  };
});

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

/**
 * Extrai os VALORES literais de uma condição Drizzle (`and`/`eq`/`inArray`).
 *
 * Serve para afirmar que uma cláusula WHERE carrega os status permitidos — a
 * correção do I-6 mora inteira ali, e um mock que aceita qualquer `.where()`
 * passaria igual com e sem a guarda.
 */
function valoresDaCondicao(condicao: unknown): unknown[] {
  const vistos = new Set<unknown>();
  const valores: unknown[] = [];

  const visita = (no: any): void => {
    if (no === null || typeof no !== 'object' || vistos.has(no)) return;
    vistos.add(no);
    if (Array.isArray(no)) {
      no.forEach(visita);
      return;
    }
    if (Array.isArray(no.queryChunks)) {
      no.queryChunks.forEach(visita);
      return;
    }
    if ('value' in no) {
      const v = no.value;
      if (Array.isArray(v)) valores.push(...v);
      else valores.push(v);
    }
  };

  visita(condicao);
  return valores;
}

describe('emitirNfeAction', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    // vi.restoreAllMocks() não zera o histórico de chamadas de um vi.fn()
    // simples (só afeta spies de vi.spyOn) — limpa explicitamente os mocks
    // que os testes usam para contar chamadas (C10).
    vendaSelectMock.mockClear();
    notaSelectMock.mockClear();
    notaStatusSelectMock.mockClear();
    adquirirTravaParaRetryMock.mockClear();
    getSessionMock.mockClear();
    notaInsertMock.mockClear();
    notaUpdateMock.mockClear();
    auditInsertMock.mockClear();
    criarPedidoVendaMock.mockClear();
    obterOuCriarIdempotencyKeyMock.mockClear();
    registrarResultadoMock.mockClear();
    emitirNfeMock.mockClear();

    getSessionMock.mockResolvedValue(SESSAO_VALIDA);
    vendaSelectMock.mockResolvedValue([VENDA]);
    notaSelectMock.mockResolvedValue([]);
    notaStatusSelectMock.mockResolvedValue([{ status: 'NFE_REQUESTED' }]);
    adquirirTravaParaRetryMock.mockResolvedValue(true);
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
      criadaEm: new Date(),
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
      criadaEm: new Date(Date.now() - 60_000),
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
      criadaEm: new Date(Date.now() - 60_000),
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

  // C18 — segundo vetor: uma emissão concorrente ainda em andamento, criada
  // há pouco (C21: dentro da janela de "em andamento", não órfã).
  it('C18/C21: recusa sem emitir de novo quando a trava já existe em PENDING recente e não foi criada por esta chamada', async () => {
    obterOuCriarIdempotencyKeyMock.mockResolvedValue({
      chave: 'chave-concorrente',
      jaExecutada: false,
      responseAnterior: null,
      criadaAgora: false,
      status: 'PENDING',
      criadaEm: new Date(), // agora mesmo — bem dentro do limite de 15min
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

  // C21 — PENDING órfã: mais de 15 minutos sem resolução. Não é mais "em
  // andamento" — é indeterminada, e a recusa NUNCA reemite sozinha.
  it('C21: recusa com mensagem de reconciliação (não "aguarde") quando a trava PENDING está órfã há mais de 15 minutos', async () => {
    obterOuCriarIdempotencyKeyMock.mockResolvedValue({
      chave: 'chave-orfa',
      jaExecutada: false,
      responseAnterior: null,
      criadaAgora: false,
      status: 'PENDING',
      criadaEm: new Date(Date.now() - 20 * 60 * 1000), // 20 minutos atrás
    });

    const resultado = await emitirNfeAction(VENDA.id);

    expect(resultado.success).toBe(false);
    expect(resultado.error).toMatch(/pode já ter sido aceita pelo Base ERP/);
    expect(resultado.error).not.toMatch(/em andamento\./i);

    expect(notaInsertMock).not.toHaveBeenCalled();
    expect(notaUpdateMock).not.toHaveBeenCalled();
    expect(emitirNfeMock).not.toHaveBeenCalled();
    expect(registrarResultadoMock).not.toHaveBeenCalled();
  });

  // C20 — a trava já foi marcada INDETERMINADO numa tentativa anterior
  // (falha ambígua). A recusa é imediata, sem depender de idade.
  it('C20: recusa com a mesma mensagem de reconciliação quando a trava já está em INDETERMINADO', async () => {
    obterOuCriarIdempotencyKeyMock.mockResolvedValue({
      chave: 'chave-indeterminada',
      jaExecutada: false,
      responseAnterior: null,
      criadaAgora: false,
      status: 'INDETERMINADO',
      criadaEm: new Date(Date.now() - 60_000),
    });

    const resultado = await emitirNfeAction(VENDA.id);

    expect(resultado.success).toBe(false);
    expect(resultado.error).toMatch(/pode já ter sido aceita pelo Base ERP/);

    expect(notaInsertMock).not.toHaveBeenCalled();
    expect(notaUpdateMock).not.toHaveBeenCalled();
    expect(emitirNfeMock).not.toHaveBeenCalled();
    expect(registrarResultadoMock).not.toHaveBeenCalled();
  });

  // C20 — classificação da falha de emitirNfe: só a ambígua vira
  // INDETERMINADO; a definitiva continua ERROR (e permitindo retry, já
  // coberto pelo teste de "branch de update" acima, que reemite depois de
  // uma ERROR anterior).
  describe('C20: classificação de falha ao chamar emitirNfe', () => {
    beforeEach(() => {
      obterOuCriarIdempotencyKeyMock.mockResolvedValue({
        chave: 'chave-nova',
        jaExecutada: false,
        responseAnterior: null,
        criadaAgora: true,
        status: 'PENDING',
        criadaEm: new Date(),
      });
    });

    // 409 entra no grupo ambíguo (C23): BaseErpError.isConflito e
    // mensagemDeErro já tratam 409 como possível emissão em andamento, e a
    // spec (linha 427, §29) manda verificar estado antes de qualquer nova
    // criação — sem endpoint de consulta (§40) e sem Idempotency-Key em
    // POST /invoice, um 409 aqui é o mesmo tipo de incerteza de uma falha
    // de rede.
    it.each([0, 409, 502, 503, 504])(
      'status %i (ambígua — rede/timeout, gateway após esgotar tentativas, ou 409) grava INDETERMINADO',
      async (status) => {
        emitirNfeMock.mockRejectedValue(
          new BaseErpError(status, null, `Base ERP respondeu ${status}`),
        );

        const resultado = await emitirNfeAction(VENDA.id);

        expect(resultado.success).toBe(false);
        expect(registrarResultadoMock).toHaveBeenCalledTimes(1);
        expect(registrarResultadoMock.mock.calls[0][2].status).toBe(
          'INDETERMINADO',
        );
      },
    );

    it.each([400, 401, 404, 422])(
      'status %i (definitiva — Base ERP respondeu recusando) grava ERROR',
      async (status) => {
        emitirNfeMock.mockRejectedValue(
          new BaseErpError(status, { erro: 'x' }, `Base ERP respondeu ${status}`),
        );

        const resultado = await emitirNfeAction(VENDA.id);

        expect(resultado.success).toBe(false);
        expect(registrarResultadoMock).toHaveBeenCalledTimes(1);
        expect(registrarResultadoMock.mock.calls[0][2].status).toBe('ERROR');
      },
    );

    // C22 — um erro que nem chegou a virar BaseErpError (ex.: env var do
    // Base ERP ausente/quebrada, estourada por getIntegrationEnv() ANTES do
    // fetch) é classificado ERROR, não INDETERMINADO: emitirNfe não tem
    // nenhum código depois de baseRequest capaz de lançar, então esse erro
    // é provadamente pré-rede — sem risco de duplicação, e não deve travar
    // a venda atrás da mensagem de reconciliação por um motivo que não tem
    // nada a ver com o Base ERP ter processado algo.
    it('erro que não é BaseErpError (ex.: falha de configuração) grava ERROR, não INDETERMINADO, e permite retry', async () => {
      emitirNfeMock.mockRejectedValue(
        new Error(
          'Variável de ambiente BASE_ERP_API_KEY não configurada. Local: defina no .env.',
        ),
      );

      const resultado = await emitirNfeAction(VENDA.id);

      expect(resultado.success).toBe(false);
      expect(registrarResultadoMock).toHaveBeenCalledTimes(1);
      expect(registrarResultadoMock.mock.calls[0][2].status).toBe('ERROR');

      // E o retry seguinte não fica bloqueado pela mensagem de reconciliação:
      // uma linha ERROR permite nova tentativa (mesmo caminho do teste de
      // "branch de update" acima, que reemite depois de uma ERROR anterior).
      obterOuCriarIdempotencyKeyMock.mockResolvedValue({
        chave: 'chave-nova',
        jaExecutada: false,
        responseAnterior: null,
        criadaAgora: false,
        status: 'ERROR',
        criadaEm: new Date(),
      });
      emitirNfeMock.mockResolvedValue({ status: 'PROCESSING' });
      notaSelectMock.mockResolvedValue([
        { id: 'nota-retry-id', status: 'NFE_ERROR' },
      ]);

      const segundaTentativa = await emitirNfeAction(VENDA.id);

      expect(segundaTentativa.success).toBe(true);
      expect(emitirNfeMock).toHaveBeenCalledTimes(2);
    });

    // Minor do C18 round 2: uma falha ao GRAVAR o resultado não pode
    // esconder o erro original do Base ERP atrás de um erro genérico de banco.
    it('preserva o erro original do Base ERP mesmo quando registrarResultado falha ao gravar', async () => {
      emitirNfeMock.mockRejectedValue(
        new BaseErpError(422, { erro: 'cliente sem CPF' }, 'Base ERP respondeu 422'),
      );
      registrarResultadoMock.mockRejectedValueOnce(
        new Error('conexão com o banco perdida'),
      );

      const resultado = await emitirNfeAction(VENDA.id);

      expect(resultado.success).toBe(false);
      expect(resultado.error).toMatch(/O Base ERP recusou os dados da nota/);
      expect(resultado.error).not.toMatch(/conexão com o banco/);
    });
  });

  // C23 — cadeia completa: um 409 na emissão grava INDETERMINADO, e a
  // PRÓXIMA chamada (que encontra a trava já em INDETERMINADO) recusa com a
  // mensagem de reconciliação em vez de reemitir como se 409 fosse uma
  // recusa definitiva do Base ERP.
  it('C23: 409 grava INDETERMINADO, e a chamada seguinte recusa sem reemitir', async () => {
    obterOuCriarIdempotencyKeyMock.mockResolvedValue({
      chave: 'chave-409',
      jaExecutada: false,
      responseAnterior: null,
      criadaAgora: true,
      status: 'PENDING',
      criadaEm: new Date(),
    });
    emitirNfeMock.mockRejectedValue(
      new BaseErpError(409, { message: 'conflict' }, 'Base ERP respondeu 409'),
    );

    const primeiraTentativa = await emitirNfeAction(VENDA.id);

    expect(primeiraTentativa.success).toBe(false);
    expect(registrarResultadoMock).toHaveBeenCalledTimes(1);
    expect(registrarResultadoMock.mock.calls[0][2].status).toBe(
      'INDETERMINADO',
    );

    // A trava agora está em INDETERMINADO (é o que a linha acima acabou de
    // gravar) — a chamada seguinte precisa encontrá-la assim.
    obterOuCriarIdempotencyKeyMock.mockResolvedValue({
      chave: 'chave-409',
      jaExecutada: false,
      responseAnterior: null,
      criadaAgora: false,
      status: 'INDETERMINADO',
      criadaEm: new Date(),
    });

    const segundaTentativa = await emitirNfeAction(VENDA.id);

    expect(segundaTentativa.success).toBe(false);
    expect(segundaTentativa.error).toMatch(
      /pode já ter sido aceita pelo Base ERP/,
    );
    // A emissão nunca roda de novo: só a UMA tentativa da primeira chamada.
    expect(emitirNfeMock).toHaveBeenCalledTimes(1);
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
        criadaEm: new Date(),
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

  // ══ A matriz que ninguém tinha coberto: STATUS DA TRAVA × STATUS DA NOTA ══
  //
  // Os testes anteriores cobriam só as diagonais confortáveis: trava SUCCESS
  // com nota em ORDER_CREATED, e nota NFE_ERROR com trava em ERROR. A
  // combinação REAL depois de uma rejeição da SEFAZ — trava SUCCESS × nota
  // NFE_ERROR — nunca tinha sido exercitada, e é exatamente onde moram o C-2 e
  // o C-3.
  describe('C-2/C-3: matriz status da trava × status da nota', () => {
    function travaEm(status: string, extras: Record<string, unknown> = {}) {
      obterOuCriarIdempotencyKeyMock.mockResolvedValue({
        chave: `chave-${status}`,
        jaExecutada: status === 'SUCCESS',
        responseAnterior: null,
        criadaAgora: false,
        status,
        criadaEm: new Date(Date.now() - 60_000),
        atualizadaEm: new Date(Date.now() - 60_000),
        ...extras,
      });
    }

    function notaEm(status: string) {
      notaSelectMock.mockResolvedValue([{ id: 'nota-existente-id', status }]);
    }

    // ── C-2 ────────────────────────────────────────────────
    it('C-2: trava SUCCESS × nota NFE_ERROR — recusa em vez de "curar" uma nota rejeitada', async () => {
      travaEm('SUCCESS');
      notaEm('NFE_ERROR');

      const resultado = await emitirNfeAction(VENDA.id);

      // ASSERÇÃO QUE SUSTENTA O PESO #1: recusa. Antes, isto respondia
      // success:true com status NFE_REQUESTED sem nenhuma chamada ao Base ERP
      // — a UI dizia "Emissão enviada ao Base ERP" para uma emissão que nunca
      // saiu, e a nota ficava num beco sem saída (reemissão exige NFE_ERROR,
      // e o status tinha acabado de deixar de ser NFE_ERROR).
      expect(resultado.success).toBe(false);
      expect(resultado.data).toBeUndefined();
      expect(resultado.error).toMatch(/Reemitir/);

      // ASSERÇÃO QUE SUSTENTA O PESO #2: nenhuma escrita na nota. É isto que
      // preserva erroCodigo/erroMensagem — a mensagem de rejeição da SEFAZ,
      // exatamente o texto que um fix round anterior gastou esforço para
      // manter na tela. O update antigo passava `erroMensagem: null`.
      expect(notaUpdateMock).not.toHaveBeenCalled();
      expect(notaInsertMock).not.toHaveBeenCalled();

      expect(emitirNfeMock).not.toHaveBeenCalled();
      expect(auditInsertMock).not.toHaveBeenCalled();
    });

    it('C-2: trava SUCCESS × nota ORDER_CREATED — o ramo de cura legítimo continua funcionando', async () => {
      travaEm('SUCCESS');
      notaEm('ORDER_CREATED');

      const resultado = await emitirNfeAction(VENDA.id);

      expect(resultado.success).toBe(true);
      expect(resultado.data?.status).toBe('NFE_REQUESTED');
      expect(emitirNfeMock).not.toHaveBeenCalled();
      expect(notaUpdateMock.mock.calls.at(-1)?.[0].status).toBe('NFE_REQUESTED');
    });

    it('C-2: trava SUCCESS × nenhuma nota — cria e cura, sem emitir de novo', async () => {
      travaEm('SUCCESS');
      notaSelectMock.mockResolvedValue([]);

      const resultado = await emitirNfeAction(VENDA.id);

      expect(resultado.success).toBe(true);
      expect(notaInsertMock).toHaveBeenCalledTimes(1);
      expect(notaInsertMock.mock.calls[0][0].status).toBe('ORDER_CREATED');
      expect(emitirNfeMock).not.toHaveBeenCalled();
    });

    it.each(['NFE_REQUESTED', 'NFE_PROCESSING', 'NFE_AUTHORIZED', 'NFE_CANCELLED'])(
      'C-2: trava SUCCESS × nota %s — recusa sem tocar na nota',
      async (status) => {
        travaEm('SUCCESS');
        notaEm(status);

        const resultado = await emitirNfeAction(VENDA.id);

        expect(resultado.success).toBe(false);
        expect(notaUpdateMock).not.toHaveBeenCalled();
        expect(emitirNfeMock).not.toHaveBeenCalled();
      },
    );

    // ── C-3 ────────────────────────────────────────────────
    it('C-3: trava ERROR × nota NFE_ERROR — adquire a trava ANTES de chamar o Base ERP', async () => {
      travaEm('ERROR');
      notaEm('NFE_ERROR');

      const resultado = await emitirNfeAction(VENDA.id);

      expect(resultado.success).toBe(true);

      // ASSERÇÃO QUE SUSTENTA O PESO: a aquisição acontece, e acontece ANTES
      // da chamada remota. Sem ela, a linha ficava dizendo ERROR durante toda
      // a chamada (até ~90s) — e ERROR é o estado que autoriza outro retry.
      expect(adquirirTravaParaRetryMock).toHaveBeenCalledTimes(1);
      expect(adquirirTravaParaRetryMock).toHaveBeenCalledWith(
        'EMIT_INVOICE',
        VENDA.id,
      );
      expect(
        adquirirTravaParaRetryMock.mock.invocationCallOrder[0],
      ).toBeLessThan(emitirNfeMock.mock.invocationCallOrder[0]);
    });

    it('C-3: quando a aquisição da trava perde, recusa sem chamar o Base ERP e sem apagar o erro anterior', async () => {
      travaEm('ERROR');
      notaEm('NFE_ERROR');
      adquirirTravaParaRetryMock.mockResolvedValue(false);

      const resultado = await emitirNfeAction(VENDA.id);

      expect(resultado.success).toBe(false);
      expect(resultado.error).toMatch(/agora mesmo/i);
      // Nem emite, nem limpa a mensagem de rejeição da tela.
      expect(emitirNfeMock).not.toHaveBeenCalled();
      expect(notaUpdateMock).not.toHaveBeenCalled();
    });

    it('C-3: a primeira tentativa (linha recém-criada em PENDING) NUNCA passa pela aquisição', async () => {
      obterOuCriarIdempotencyKeyMock.mockResolvedValue({
        chave: 'chave-nova',
        jaExecutada: false,
        responseAnterior: null,
        criadaAgora: true,
        status: 'PENDING',
        criadaEm: new Date(),
        atualizadaEm: new Date(),
      });

      await emitirNfeAction(VENDA.id);

      expect(adquirirTravaParaRetryMock).not.toHaveBeenCalled();
      expect(emitirNfeMock).toHaveBeenCalledTimes(1);
    });

    it('C-3: uma linha antiga readquirida agora conta como "em andamento", não como órfã (C21)', async () => {
      // criadaEm lá atrás (primeira tentativa, há horas), atualizadaEm agora
      // (aquisição do retry que está em voo).
      travaEm('PENDING', {
        criadaEm: new Date(Date.now() - 6 * 60 * 60 * 1000),
        atualizadaEm: new Date(),
      });
      notaEm('NFE_ERROR');

      const resultado = await emitirNfeAction(VENDA.id);

      expect(resultado.success).toBe(false);
      expect(resultado.error).toMatch(/em andamento/i);
      expect(resultado.error).not.toMatch(/pode já ter sido aceita/);
      expect(emitirNfeMock).not.toHaveBeenCalled();
    });
  });

  // ══ I-6 ════════════════════════════════════════════════════
  describe('I-6: a escrita de NFE_REQUESTED não regride a nota', () => {
    beforeEach(() => {
      obterOuCriarIdempotencyKeyMock.mockResolvedValue({
        chave: 'chave-nova',
        jaExecutada: false,
        responseAnterior: null,
        criadaAgora: true,
        status: 'PENDING',
        criadaEm: new Date(),
        atualizadaEm: new Date(),
      });
    });

    it('a escrita é condicionada aos estados de onde NFE_REQUESTED é legítimo', async () => {
      await emitirNfeAction(VENDA.id);

      const chamada = notaUpdateMock.mock.calls.find(
        (c) => c[0].status === 'NFE_REQUESTED',
      );
      expect(chamada).toBeDefined();

      // ASSERÇÃO QUE SUSTENTA O PESO: a condição do UPDATE carrega os status
      // permitidos. Com o `where(eq(id))` solto de antes, estes valores não
      // existem em lugar nenhum da query.
      const valores = valoresDaCondicao(chamada![1]);
      expect(valores).toContain('ORDER_CREATED');
      expect(valores).toContain('DRAFT');
      // E NFE_ERROR fica de fora de propósito (coerência com o C-2).
      expect(valores).not.toContain('NFE_ERROR');
    });

    it('quando o webhook chega primeiro, devolve o status REAL em vez de fingir NFE_REQUESTED', async () => {
      // A guarda não casou nenhuma linha: a nota já tinha avançado.
      notaUpdateMock.mockImplementation((valores: { status?: string }) =>
        valores.status === 'NFE_REQUESTED' ? [] : undefined,
      );
      notaStatusSelectMock.mockResolvedValue([{ status: 'NFE_AUTHORIZED' }]);

      const resultado = await emitirNfeAction(VENDA.id);

      // A emissão foi mesmo aceita, então continua sucesso...
      expect(resultado.success).toBe(true);
      // ...mas a action NUNCA reporta (nem grava) uma regressão de status.
      expect(resultado.data?.status).toBe('NFE_AUTHORIZED');
      expect(auditInsertMock.mock.calls[0][0].dadosNovos).toMatchObject({
        regressaoEvitada: true,
        statusFinal: 'NFE_AUTHORIZED',
      });
    });
  });

  // ══ I-7 ════════════════════════════════════════════════════
  describe('I-7: base_invoice_id é persistido', () => {
    beforeEach(() => {
      obterOuCriarIdempotencyKeyMock.mockResolvedValue({
        chave: 'chave-nova',
        jaExecutada: false,
        responseAnterior: null,
        criadaAgora: true,
        status: 'PENDING',
        criadaEm: new Date(),
        atualizadaEm: new Date(),
      });
    });

    it('grava o id devolvido pela emissão', async () => {
      emitirNfeMock.mockResolvedValue({ id: 987654, status: 'PROCESSING' });

      await emitirNfeAction(VENDA.id);

      // ASSERÇÃO QUE SUSTENTA O PESO: existe um UPDATE com baseInvoiceId.
      // Antes, `respostaEmissao` era descartada depois de virar só
      // responsePayload, e a coluna ficava null para sempre.
      const gravou = notaUpdateMock.mock.calls.find(
        (c) => c[0].baseInvoiceId !== undefined,
      );
      expect(gravou?.[0].baseInvoiceId).toBe('987654');
    });

    it('não grava nada quando a resposta não traz id utilizável (mesma guarda de createSalesOrder)', async () => {
      emitirNfeMock.mockResolvedValue({ id: '   ', status: 'PROCESSING' });

      await emitirNfeAction(VENDA.id);

      expect(
        notaUpdateMock.mock.calls.some((c) => c[0].baseInvoiceId !== undefined),
      ).toBe(false);
    });

    it('no ramo de cura, recupera o id do response já gravado na trava', async () => {
      notaSelectMock.mockResolvedValue([
        { id: 'nota-presa-id', status: 'ORDER_CREATED' },
      ]);
      obterOuCriarIdempotencyKeyMock.mockResolvedValue({
        chave: 'chave-ja-sucesso',
        jaExecutada: true,
        responseAnterior: { id: 4242, status: 'PROCESSING' },
        criadaAgora: false,
        status: 'SUCCESS',
        criadaEm: new Date(Date.now() - 60_000),
        atualizadaEm: new Date(Date.now() - 60_000),
      });

      await emitirNfeAction(VENDA.id);

      const gravou = notaUpdateMock.mock.calls.find(
        (c) => c[0].baseInvoiceId !== undefined,
      );
      expect(gravou?.[0].baseInvoiceId).toBe('4242');
      expect(emitirNfeMock).not.toHaveBeenCalled();
    });
  });

  // ══ I-2 ════════════════════════════════════════════════════
  describe('I-2: sessão validada de verdade', () => {
    beforeEach(() => {
      obterOuCriarIdempotencyKeyMock.mockResolvedValue({
        chave: 'chave-nova',
        jaExecutada: false,
        responseAnterior: null,
        criadaAgora: true,
        status: 'PENDING',
        criadaEm: new Date(),
        atualizadaEm: new Date(),
      });
    });

    it('sem sessão, recusa antes de ler a venda e antes de qualquer chamada ao Base ERP', async () => {
      getSessionMock.mockResolvedValue(null);

      const resultado = await emitirNfeAction(VENDA.id);

      // ASSERÇÃO QUE SUSTENTA O PESO: um cookie forjado com o nome certo
      // passava pelo middleware (`getSessionCookie` só confere EXISTÊNCIA) e
      // emitia NF-e, com a auditoria registrando "Sistema / Usuário".
      expect(resultado.success).toBe(false);
      expect(resultado.error).toMatch(/sessão/i);
      expect(vendaSelectMock).not.toHaveBeenCalled();
      expect(criarPedidoVendaMock).not.toHaveBeenCalled();
      expect(emitirNfeMock).not.toHaveBeenCalled();
      expect(notaInsertMock).not.toHaveBeenCalled();
    });

    it('sessão sem usuário também é recusa', async () => {
      getSessionMock.mockResolvedValue({ session: { id: 's1' } });

      const resultado = await emitirNfeAction(VENDA.id);

      expect(resultado.success).toBe(false);
      expect(emitirNfeMock).not.toHaveBeenCalled();
    });

    it('falha ao consultar a sessão é recusa, nunca degradação para anônimo', async () => {
      getSessionMock.mockRejectedValue(new Error('banco de sessão fora do ar'));

      const resultado = await emitirNfeAction(VENDA.id);

      expect(resultado.success).toBe(false);
      expect(emitirNfeMock).not.toHaveBeenCalled();
      // E não vaza o erro técnico para a UI.
      expect(resultado.error).not.toMatch(/fora do ar/);
    });

    it('a auditoria registra o usuário da sessão, não "Sistema / Usuário"', async () => {
      await emitirNfeAction(VENDA.id);

      const auditoria = auditInsertMock.mock.calls[0][0];
      expect(auditoria.userId).toBe(SESSAO_VALIDA.user.id);
      expect(auditoria.userName).toBe('Operadora Fiscal');
      expect(auditoria.userEmail).toBe(SESSAO_VALIDA.user.email);
    });
  });
});
