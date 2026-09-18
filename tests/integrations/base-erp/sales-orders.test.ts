// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const vendaSelectMock = vi.fn();
const itensSelectMock = vi.fn();
const reqSelectMock = vi.fn();
const insertMock = vi.fn();
const updateMock = vi.fn();

/**
 * O mock distingue as consultas pelo método TERMINAL da cadeia, não pelo nome
 * interno da tabela — `tabela._.name` depende de detalhe interno do Drizzle e
 * quebra em upgrade.
 *
 * criarPedidoVenda consulta nesta ordem:
 *   1. vendas                 → .where().limit(1)   (1ª chamada a limit)
 *   2. venda_itens            → .where().orderBy()  (única que usa orderBy)
 *   3. integracao_requisicoes → .where().limit(1)   (2ª chamada em diante a limit,
 *      inclusive a reconsulta de obterOuCriarIdempotencyKey quando perde a
 *      corrida do onConflictDoNothing — C17)
 */
let chamadasLimit = 0;

/**
 * insertMock CAPTURA o objeto passado a `.values()` e o devolve dentro do
 * array de `.returning()`, como um `INSERT ... RETURNING` real faria para uma
 * coluna sem default/trigger (`idempotency_key` é `text` puro — ver
 * db/schema/notas-fiscais.ts). Um valor fixo aqui faria o teste validar o
 * próprio mock em vez do comportamento do código (C14).
 */
vi.mock('@/lib/db/client', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () => {
            chamadasLimit += 1;
            return chamadasLimit === 1 ? vendaSelectMock() : reqSelectMock();
          },
          orderBy: () => itensSelectMock(),
        }),
      }),
    }),
    insert: () => ({
      values: (valores: unknown) => ({
        onConflictDoNothing: () => ({
          returning: () => insertMock(valores),
        }),
      }),
    }),
    // `.where()` devolve um thenable que também serve `.returning()`: desde a
    // guarda do I-5 (`registrarResultado`) e a aquisição do C-3
    // (`adquirirTravaParaRetry`), os updates de `integracao_requisicoes`
    // precisam saber QUANTAS linhas foram afetadas. Um `updateMock` que
    // resolve `undefined` continua significando "update bem-sucedido" = 1
    // linha afetada, que é o que os testes deste arquivo sempre assumiram.
    update: () => ({
      set: () => ({
        where: () => {
          const p = Promise.resolve(updateMock());
          return Object.assign(p, {
            returning: () =>
              p.then((v) => (Array.isArray(v) ? v : [{ id: 'linha-mock' }])),
          });
        },
      }),
    }),
  },
}));

vi.mock('@/lib/integrations/base-erp/customers', () => ({
  sincronizarCliente: vi.fn().mockResolvedValue('109988777'),
}));

vi.mock('@/lib/integrations/base-erp/products', () => ({
  sincronizarProduto: vi.fn().mockResolvedValue('1234567890'),
}));

import {
  criarPedidoVenda,
  VendaSemItensError,
} from '@/lib/integrations/base-erp/sales-orders';

const VENDA = {
  id: 'v1111111-1111-1111-1111-111111111111',
  numero: 1,
  clienteId: 'c1111111-1111-1111-1111-111111111111',
  clienteNome: 'TechSul Soluções em TI Ltda',
  valorTotal: '3450.00',
  status: 'APROVADA',
  baseSalesOrderId: null as string | null,
};

const ITENS = [
  {
    produtoId: 'p1111111-1111-1111-1111-111111111111',
    quantidade: '1.000',
    precoUnitario: '3450.00',
  },
];

describe('criarPedidoVenda', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    chamadasLimit = 0;
    // vi.restoreAllMocks() não zera o histórico de chamadas de um vi.fn()
    // simples (só afeta spies de vi.spyOn) — limpa explicitamente os mocks
    // do módulo para os testes que fazem asserção sobre contagem de chamadas.
    vendaSelectMock.mockClear();
    itensSelectMock.mockClear();
    reqSelectMock.mockClear();
    insertMock.mockClear();
    updateMock.mockClear();
    Object.assign(process.env, {
      BASE_ERP_BASE_URL: 'https://api-sandbox.baseerp.com.br',
      BASE_ERP_API_KEY: 'chave-de-teste',
      BASE_WEBHOOK_TOKEN: 'token-de-teste',
    });
    vendaSelectMock.mockResolvedValue([VENDA]);
    itensSelectMock.mockResolvedValue(ITENS);
    reqSelectMock.mockResolvedValue([]);
    // Eco do que foi passado a `.values()` — ver comentário do mock acima (C14).
    insertMock.mockImplementation((valores) => Promise.resolve([valores]));
    updateMock.mockResolvedValue(undefined);
  });

  // T03 do §34
  it('cria o pedido com os itens e devolve o salesOrderId', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 10040055 }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const salesOrderId = await criarPedidoVenda(VENDA.id);

    expect(salesOrderId).toBe('10040055');
    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body);
    expect(body.customerId).toBe(109988777);
    expect(body.externalReference).toBe('VENDA-000001');
    expect(body.typeOfShipping).toBe('SEM_FRETE');
    expect(body.orderItems).toEqual([
      { productId: 1234567890, unitPrice: 3450, quantity: 1 },
    ]);
    // Idempotency-Key precisa ir no header (§10) e ser EXATAMENTE a chave que
    // foi persistida em integracao_requisicoes — não um valor hardcoded do
    // mock (C14). A chave em si é gerada por crypto.randomUUID() dentro do
    // código, então comparamos contra o que foi de fato gravado.
    expect(insertMock).toHaveBeenCalledTimes(1);
    const chaveGravada = insertMock.mock.calls[0][0].idempotencyKey;
    expect(typeof chaveGravada).toBe('string');
    expect(chaveGravada.length).toBeGreaterThan(0);
    expect(init.headers['Idempotency-Key']).toBe(chaveGravada);
  });

  // T04 do §34
  it('não recria o pedido quando a venda já tem baseSalesOrderId', async () => {
    vendaSelectMock.mockResolvedValue([
      { ...VENDA, baseSalesOrderId: '10040055' },
    ]);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const salesOrderId = await criarPedidoVenda(VENDA.id);

    expect(salesOrderId).toBe('10040055');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // T11 do §34
  it('recusa venda sem itens antes de chamar a API', async () => {
    itensSelectMock.mockResolvedValue([]);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(criarPedidoVenda(VENDA.id)).rejects.toBeInstanceOf(
      VendaSemItensError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reusa a chave de idempotência já persistida em vez de gerar outra', async () => {
    reqSelectMock.mockResolvedValue([
      {
        idempotencyKey: 'chave-ja-persistida',
        status: 'PENDING',
        responsePayload: null,
      },
    ]);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 10040055 }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await criarPedidoVenda(VENDA.id);

    expect(fetchMock.mock.calls[0][1].headers['Idempotency-Key']).toBe(
      'chave-ja-persistida',
    );
    // Não gravou chave nova
    expect(insertMock).not.toHaveBeenCalled();
  });

  // C12a — resposta 2xx sem id utilizável não pode virar "undefined" persistido
  it('rejeita quando o Base ERP responde 2xx sem id, e não grava nada em vendas', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({}), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(criarPedidoVenda(VENDA.id)).rejects.toThrow(
      /não devolveu um id/i,
    );
    // A única gravação possível aqui é o registro de ERRO em
    // integracao_requisicoes — a atualização de vendas.baseSalesOrderId fica
    // estruturalmente fora do alcance quando essa validação falha.
    expect(updateMock).toHaveBeenCalledTimes(1);
  });

  // C12b — gravação local falhando depois do pedido criado no Base ERP precisa
  // barulhar, não duplicar silenciosamente
  it('avisa com o id remoto quando a gravação local falha após criar o pedido no Base ERP', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 10040055 }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    // 1ª chamada a update() é o registrarResultado(SUCCESS); a 2ª é a
    // gravação de vendas.baseSalesOrderId, que aqui falha.
    updateMock
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('conexão perdida'));

    await expect(criarPedidoVenda(VENDA.id)).rejects.toThrow(/10040055/);
    expect(updateMock).toHaveBeenCalledTimes(2);
  });

  // C16 — a réplica de uma requisição já concluída com sucesso não tinha
  // cobertura nenhuma. É essa lacuna que deixou o C15 passar despercebido.
  describe('quando a requisição já foi concluída com sucesso antes (réplica)', () => {
    it('devolve o id salvo sem chamar o Base ERP, e cura a coluna local que ficou null', async () => {
      reqSelectMock.mockResolvedValue([
        {
          idempotencyKey: 'chave-ja-executada',
          status: 'SUCCESS',
          responsePayload: { id: 10040055 },
        },
      ]);
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      const salesOrderId = await criarPedidoVenda(VENDA.id);

      expect(salesOrderId).toBe('10040055');
      expect(fetchMock).not.toHaveBeenCalled();
      // C15: venda.baseSalesOrderId (na fixture) está null — a réplica precisa
      // tentar gravar localmente UMA vez para curar a coluna, em vez de só
      // devolver o id e deixar a inconsistência do C11b para sempre.
      expect(updateMock).toHaveBeenCalledTimes(1);
    });

    it('avisa com o id remoto quando a cura da gravação local falha de novo', async () => {
      reqSelectMock.mockResolvedValue([
        {
          idempotencyKey: 'chave-ja-executada',
          status: 'SUCCESS',
          responsePayload: { id: 10040055 },
        },
      ]);
      updateMock.mockRejectedValue(new Error('conexão perdida'));
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      await expect(criarPedidoVenda(VENDA.id)).rejects.toThrow(/10040055/);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rejeita quando o response salvo da réplica não tem um id utilizável', async () => {
      reqSelectMock.mockResolvedValue([
        {
          idempotencyKey: 'chave-ja-executada',
          status: 'SUCCESS',
          responsePayload: {},
        },
      ]);
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      await expect(criarPedidoVenda(VENDA.id)).rejects.toThrow(
        /id utilizável/i,
      );
      expect(fetchMock).not.toHaveBeenCalled();
      expect(updateMock).not.toHaveBeenCalled();
    });
  });

  // C17 — a unique de (provider, operation, idempotency_key) não impede duas
  // chamadas concorrentes para a MESMA venda de criarem duas chaves
  // diferentes. A perdedora da corrida de onConflictDoNothing() precisa
  // reaproveitar a linha da vencedora, não estourar erro nem inserir de novo.
  it('quando perde a corrida de criação da chave, reconsulta e reaproveita a chave da vencedora', async () => {
    reqSelectMock
      .mockResolvedValueOnce([]) // 1ª consulta em obterOuCriarIdempotencyKey: nada ainda
      .mockResolvedValueOnce([
        {
          idempotencyKey: 'chave-da-vencedora',
          status: 'PENDING',
          responsePayload: null,
        },
      ]); // reconsulta após onConflictDoNothing() não inserir nada
    insertMock.mockResolvedValue([]); // perdeu a corrida
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 10040055 }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const salesOrderId = await criarPedidoVenda(VENDA.id);

    expect(salesOrderId).toBe('10040055');
    expect(fetchMock.mock.calls[0][1].headers['Idempotency-Key']).toBe(
      'chave-da-vencedora',
    );
  });
});
