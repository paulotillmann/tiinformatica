// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Teste de integração da corrida descrita no relatório
 * (.superpowers/sdd/2026-09-16-nfe-base-erp/opcao-a-report.md): `emitirNfe`
 * estoura timeout depois de ter sido processado pelo Base ERP, o webhook
 * chega e AUTORIZA a nota ENQUANTO `emitirNfeAction` ainda está em voo, e só
 * depois `finalizarComoRequested` roda.
 *
 * Diferente de tests/actions/notas-fiscais.test.ts (que mocka `db` na
 * fronteira de UMA action e verifica só como o código REAGE a "0 linhas
 * afetadas"), aqui as DUAS funções reais — `emitirNfeAction` e
 * `processarEventoFiscal` — rodam de verdade contra um `db` fake
 * compartilhado com estado mutável. Isso exercita, ao mesmo tempo:
 *
 * 1. `podeTransicionar('ORDER_CREATED', 'NFE_AUTHORIZED')` de verdade (não
 *    mockado) dentro de `processarEventoFiscal` — é o mapa corrigido em
 *    `invoices.ts` que decide se o webhook consegue escrever ou é
 *    descartado.
 * 2. A guarda condicional de `finalizarComoRequested`
 *    (STATUS_QUE_PODEM_VIRAR_REQUESTED) rodando contra o estado REAL que o
 *    passo 1 acabou de gravar, não um resultado insinuado pelo teste.
 *
 * Sem a correção do mapa, o passo 1 recusaria a transição (a nota ficaria
 * presa em ORDER_CREATED, o motivo real da SEFAZ seria perdido), e a guarda
 * do passo 2 CASARIA ORDER_CREATED normalmente — regredindo a nota para
 * NFE_REQUESTED por cima de uma autorização real. É essa dupla que este
 * teste comprova que não acontece mais.
 */

let notaMock: Record<string, unknown> | undefined;
let eventoMock: Record<string, unknown>;
const auditoriaMock: Record<string, unknown>[] = [];

vi.mock('@/lib/db/client', async () => {
  const schemaNotas = await import('@/db/schema/notas-fiscais');
  const schemaVendas = await import('@/db/schema/vendas');
  const schemaAudit = await import('@/db/schema/audit-logs');

  return {
    db: {
      select: () => ({
        from: (tabela: unknown) => ({
          where: () => ({
            // Selects sem orderBy: vendas, webhook_eventos,
            // integracao_requisicoes, e a reconsulta de status por id.
            limit: () => {
              if (tabela === schemaVendas.vendas) {
                return Promise.resolve([VENDA]);
              }
              if (tabela === schemaNotas.webhookEventos) {
                return Promise.resolve([eventoMock]);
              }
              if (tabela === schemaNotas.integracaoRequisicoes) {
                // Nenhuma trava pendurada — liberarTravaEmissaoSeIndeterminada vira no-op.
                return Promise.resolve([]);
              }
              if (tabela === schemaNotas.notasFiscais) {
                return Promise.resolve(
                  notaMock ? [{ status: notaMock.status }] : [],
                );
              }
              throw new Error('select() em tabela inesperada no mock de teste');
            },
            // Selects com orderBy: busca da nota ativa, tanto pela venda
            // (emitirNfeAction) quanto pela externalReference (webhook-handler).
            orderBy: () => ({
              limit: () =>
                tabela === schemaNotas.notasFiscais
                  ? Promise.resolve(notaMock ? [notaMock] : [])
                  : Promise.reject(
                      new Error('select().orderBy() em tabela inesperada'),
                    ),
            }),
          }),
        }),
      }),
      insert: (tabela: unknown) => ({
        values: (valores: Record<string, unknown>) => {
          if (tabela === schemaNotas.notasFiscais) {
            notaMock = { id: 'nota-race-1', ativo: true, ...valores };
            return { returning: () => Promise.resolve([notaMock]) };
          }
          if (tabela === schemaAudit.auditLogs) {
            auditoriaMock.push(valores);
            return Promise.resolve(undefined);
          }
          throw new Error('insert() em tabela inesperada no mock de teste');
        },
      }),
      update: (tabela: unknown) => ({
        set: (valores: Record<string, unknown>) => ({
          where: () => {
            if (tabela === schemaNotas.webhookEventos) {
              Object.assign(eventoMock, valores);
              return Promise.resolve(undefined);
            }
            if (tabela === schemaNotas.integracaoRequisicoes) {
              return Promise.resolve(undefined);
            }
            if (tabela === schemaNotas.notasFiscais) {
              let resultado: unknown;
              if ('requestedAt' in valores) {
                // A ÚNICA escrita condicionada da máquina de estados local:
                // finalizarComoRequested só grava NFE_REQUESTED se o status
                // atual (real, mutado pelo passo do webhook acima) ainda
                // estiver em ORDER_CREATED/DRAFT — o mesmo comportamento que
                // `inArray(status, STATUS_QUE_PODEM_VIRAR_REQUESTED)` teria
                // no Postgres real.
                const permitido = notaMock
                  ? ['ORDER_CREATED', 'DRAFT'].includes(
                      notaMock.status as string,
                    )
                  : false;
                if (permitido && notaMock) {
                  Object.assign(notaMock, valores);
                  resultado = [{ id: notaMock.id, status: notaMock.status }];
                } else {
                  resultado = [];
                }
              } else if (notaMock) {
                Object.assign(notaMock, valores);
                resultado = undefined;
              }
              const p = Promise.resolve(resultado);
              return Object.assign(p, {
                returning: () => Promise.resolve(resultado ?? []),
              });
            }
            throw new Error('update() em tabela inesperada no mock de teste');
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

vi.mock('@/lib/integrations/base-erp/sales-orders', () => ({
  idUtilizavel: (v: unknown) =>
    typeof v === 'string' && v.trim().length > 0
      ? v.trim()
      : typeof v === 'number'
        ? String(v)
        : null,
  criarPedidoVenda: (...args: unknown[]) => criarPedidoVendaMock(...args),
  obterOuCriarIdempotencyKey: (...args: unknown[]) =>
    obterOuCriarIdempotencyKeyMock(...args),
  registrarResultado: (...args: unknown[]) => registrarResultadoMock(...args),
  adquirirTravaParaRetry: (...args: unknown[]) =>
    adquirirTravaParaRetryMock(...args),
}));

/**
 * Só `emitirNfe` é mockado. `podeTransicionar`/`TRANSICOES_VALIDAS` continuam
 * REAIS — é a correção sob teste — e é exatamente por isso que este mock
 * chama `processarEventoFiscal` de verdade lá dentro, simulando o webhook
 * chegando enquanto o POST /invoice ainda está "em voo".
 */
const emitirNfeRaceMock = vi.fn(async (_baseSalesOrderId: string) => {
  const { processarEventoFiscal } = await import(
    '@/lib/integrations/base-erp/webhook-handler'
  );
  await processarEventoFiscal('evt-race-1');
  return { status: 'PROCESSING' };
});

vi.mock('@/lib/integrations/base-erp/invoices', async (importOriginal) => {
  const real =
    await importOriginal<typeof import('@/lib/integrations/base-erp/invoices')>();
  return {
    ...real,
    emitirNfe: (...args: [string]) => emitirNfeRaceMock(...args),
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
    id: 'u2222222-2222-2222-2222-222222222222',
    name: 'Operadora Fiscal',
    email: 'fiscal@tiinformatica.com.br',
  },
};

const VENDA = {
  id: 'v2222222-2222-2222-2222-222222222222',
  numero: 999,
  clienteId: 'c2222222-2222-2222-2222-222222222222',
  clienteNome: 'Cliente Corrida Ltda',
  valorTotal: '2500.00',
  status: 'APROVADA',
};

import { emitirNfeAction } from '@/app/actions/notas-fiscais';

describe('corrida real: webhook autoriza a nota enquanto emitirNfeAction ainda está em voo', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    notaMock = undefined;
    auditoriaMock.length = 0;
    eventoMock = {
      id: 'evt-race-1',
      provider: 'BASE_ERP',
      eventId: 'evt_race_1',
      eventType: 'INVOICE_NFE_AUTHORIZED',
      payload: {
        id: 'evt_race_1',
        event: 'INVOICE_NFE_AUTHORIZED',
        externalReference: 'VENDA-000999',
        invoice: {
          number: '999',
          series: '1',
          accessKey: '35200899999000',
          protocol: '135200099999000',
          xmlUrl: 'https://base.erp/xml/999',
          danfeUrl: 'https://base.erp/danfe/999',
        },
      },
      processedAt: null,
      erroProcessamento: null,
      createdAt: new Date(),
    };

    getSessionMock.mockResolvedValue(SESSAO_VALIDA);
    criarPedidoVendaMock.mockResolvedValue('BSO-999');
    obterOuCriarIdempotencyKeyMock.mockResolvedValue({
      chave: 'chave-race',
      jaExecutada: false,
      responseAnterior: null,
      criadaAgora: true,
      status: 'PENDING',
      criadaEm: new Date(),
      atualizadaEm: new Date(),
    });
    registrarResultadoMock.mockResolvedValue(undefined);
    adquirirTravaParaRetryMock.mockResolvedValue(true);
    emitirNfeRaceMock.mockClear();

    // A select de `vendas` não passa pela variável mutável `notaMock` —
    // reatribui aqui para deixar explícito que este teste usa uma venda fixa.
  });

  it('a nota termina em NFE_AUTHORIZED (com os dados fiscais reais), não regredida para NFE_REQUESTED', async () => {
    const resultado = await emitirNfeAction(VENDA.id);

    // ASSERÇÃO QUE SUSTENTA O PESO #1: o retorno da action é o status REAL
    // (NFE_AUTHORIZED), nunca um NFE_REQUESTED inventado por cima de uma nota
    // que o Base ERP já confirmou autorizada. Sem a correção do mapa,
    // `processarEventoFiscal` teria recusado a transição (nota parada em
    // ORDER_CREATED), a guarda de `finalizarComoRequested` teria casado
    // ORDER_CREATED normalmente, e este valor seria 'NFE_REQUESTED'.
    expect(resultado.success).toBe(true);
    expect(resultado.data?.status).toBe('NFE_AUTHORIZED');

    // ASSERÇÃO QUE SUSTENTA O PESO #2: o estado real da "tabela" reflete a
    // autorização, com os dados fiscais do payload do webhook preservados —
    // não sobrescritos pela escrita de NFE_REQUESTED que rodou depois.
    expect(notaMock?.status).toBe('NFE_AUTHORIZED');
    expect(notaMock?.chaveAcesso).toBe('35200899999000');
    expect(notaMock?.protocolo).toBe('135200099999000');

    // ASSERÇÃO QUE SUSTENTA O PESO #3: o evento do webhook foi processado de
    // verdade (sem erro de transição) — é a outra metade da correção. Sem
    // ela, `erroProcessamento` conteria 'Transição ORDER_CREATED →
    // NFE_AUTHORIZED não é permitida.' e este campo seria uma string, não null.
    expect(eventoMock.processedAt).toBeInstanceOf(Date);
    expect(eventoMock.erroProcessamento).toBeNull();

    // ASSERÇÃO QUE SUSTENTA O PESO #4: a auditoria registra a regressão
    // evitada por `finalizarComoRequested` — prova de que a guarda REALMENTE
    // rodou (não casou nada) em vez de nunca ter sido exercitada.
    const auditoriaDaAction = auditoriaMock.find(
      (a) => a.acao === 'NFE_REQUESTED',
    );
    expect(auditoriaDaAction?.dadosNovos).toMatchObject({
      regressaoEvitada: true,
      statusFinal: 'NFE_AUTHORIZED',
    });
  });
});
