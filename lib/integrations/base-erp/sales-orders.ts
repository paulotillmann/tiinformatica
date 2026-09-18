import { and, eq, asc, ne } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { vendas, vendaItens } from '@/db/schema/vendas';
import { integracaoRequisicoes } from '@/db/schema/notas-fiscais';
import { baseRequest, BaseErpError } from './client';
import { sincronizarCliente } from './customers';
import { sincronizarProduto } from './products';
import type {
  BaseSalesOrderInput,
  BaseSalesOrderItemInput,
  BaseEntityResponse,
} from './types';

const OPERACAO_PEDIDO = 'createSalesOrder';

export class VendaSemItensError extends Error {
  constructor(numero: number) {
    super(
      `Venda ${numero} não tem itens. ` +
        `A NF-e precisa de pelo menos um produto válido no pedido.`,
    );
    this.name = 'VendaSemItensError';
  }
}

export interface ChaveIdempotencia {
  chave: string;
  jaExecutada: boolean;
  responseAnterior: unknown;
  /**
   * true somente quando ESTA chamada inseriu a linha agora — venceu a
   * corrida do onConflictDoNothing() ou não havia linha nenhuma antes dela.
   * Uma chamada que encontrou uma linha já existente, mesmo em PENDING,
   * nunca criou nada agora (C18): é essa distinção que permite ao chamador
   * saber se pode prosseguir com uma operação de efeito único no Base ERP,
   * ou se precisa recusar por já haver outra tentativa em andamento.
   */
  criadaAgora: boolean;
  /** Status bruto da linha (PENDING | SUCCESS | ERROR | INDETERMINADO), para o chamador decidir. */
  status: string;
  /**
   * Quando a linha foi criada. Permite ao chamador decidir se uma linha
   * parada em PENDING ainda está "em andamento" ou se é órfã — uma tentativa
   * que travou sem nunca gravar o resultado (C21).
   */
  criadaEm: Date;
  /**
   * Última escrita na linha. C-3: uma linha que estava em ERROR e foi
   * readquirida para PENDING por um retry tem `criadaEm` lá atrás (a primeira
   * tentativa) e `atualizadaEm` = o instante da aquisição. Sem isto, o retry
   * recém-adquirido seria classificado como "PENDING órfã" (C21) por uma
   * chamada concorrente, só porque a linha é antiga.
   */
  atualizadaEm: Date;
}

/**
 * Guarda de id devolvido pelo Base ERP.
 *
 * Existe desde a criação do pedido (C11b/C15): gravar `String(undefined)`
 * criaria um "undefined" persistido que satisfaria o short-circuit de
 * idempotência para sempre, como se o recurso remoto existisse. Extraída aqui
 * para ser a MESMA guarda em todo lugar que persiste um id remoto —
 * `createSalesOrder` e, desde o I-7, `notas_fiscais.base_invoice_id`.
 *
 * Devolve o id normalizado como texto, ou null quando não é utilizável.
 */
export function idUtilizavel(valor: unknown): string | null {
  if (valor === undefined || valor === null) return null;
  const texto = String(valor).trim();
  return texto === '' ? null : texto;
}

/**
 * Devolve a chave de idempotência da operação, criando-a apenas na primeira vez.
 *
 * Este é o ponto crítico do §10 e do "Atenção" do §25: a chave é criada UMA vez
 * e persistida ANTES da primeira tentativa. Um retry do mesmo comando reencontra
 * a chave aqui e reenvia a mesma — gerar uma nova recriaria o pedido no Base ERP.
 */
export async function obterOuCriarIdempotencyKey(
  operation: string,
  entityId: string,
): Promise<ChaveIdempotencia> {
  const existente = await db
    .select()
    .from(integracaoRequisicoes)
    .where(
      and(
        eq(integracaoRequisicoes.operation, operation),
        eq(integracaoRequisicoes.entityId, entityId),
      ),
    )
    .limit(1);

  if (existente.length > 0) {
    const registro = existente[0];
    return {
      chave: registro.idempotencyKey,
      jaExecutada: registro.status === 'SUCCESS',
      responseAnterior: registro.responsePayload,
      criadaAgora: false,
      status: registro.status,
      criadaEm: registro.createdAt,
      atualizadaEm: registro.updatedAt,
    };
  }

  const inserido = await db
    .insert(integracaoRequisicoes)
    .values({
      provider: 'BASE_ERP',
      operation,
      idempotencyKey: crypto.randomUUID(),
      entityId,
      status: 'PENDING',
    })
    // Duas chamadas concorrentes para a mesma (operation, entityId) disputam a
    // unique de C17. Quem perde a corrida não deve estourar erro — deve
    // reaproveitar a linha de quem venceu (§10).
    .onConflictDoNothing()
    .returning();

  if (inserido.length === 0) {
    const [ganhador] = await db
      .select()
      .from(integracaoRequisicoes)
      .where(
        and(
          eq(integracaoRequisicoes.operation, operation),
          eq(integracaoRequisicoes.entityId, entityId),
        ),
      )
      .limit(1);

    if (!ganhador) {
      // Não deveria acontecer: o conflito só ocorre se uma linha já existe.
      throw new Error(
        `Corrida ao criar a requisição de integração para ${operation}/${entityId}, ` +
          `mas a linha vencedora não foi encontrada ao reconsultar.`,
      );
    }

    return {
      chave: ganhador.idempotencyKey,
      jaExecutada: ganhador.status === 'SUCCESS',
      responseAnterior: ganhador.responsePayload,
      criadaAgora: false,
      status: ganhador.status,
      criadaEm: ganhador.createdAt,
      atualizadaEm: ganhador.updatedAt,
    };
  }

  return {
    chave: inserido[0].idempotencyKey,
    jaExecutada: false,
    responseAnterior: null,
    criadaAgora: true,
    status: inserido[0].status,
    criadaEm: inserido[0].createdAt,
    atualizadaEm: inserido[0].updatedAt,
  };
}

/**
 * Grava `vendas.baseSalesOrderId` localmente. Se a gravação falhar, o pedido
 * JÁ existe no Base ERP — a mensagem precisa nomear o id remoto para que o
 * operador vincule à mão, senão a próxima tentativa cria um segundo pedido no
 * ERP fiscal, silenciosamente (C11b).
 */
async function gravarBaseSalesOrderId(
  vendaId: string,
  vendaNumero: number,
  baseSalesOrderId: string,
): Promise<void> {
  try {
    await db
      .update(vendas)
      .set({ baseSalesOrderId, updatedAt: new Date() })
      .where(eq(vendas.id, vendaId));
  } catch (err) {
    throw new Error(
      `Pedido da venda ${vendaNumero} foi criado no Base ERP com o id ` +
        `${baseSalesOrderId}, mas não foi possível gravar esse id no banco local. ` +
        `Vincule manualmente antes de emitir NF-e para esta venda, ou um ` +
        `segundo pedido será criado no ERP. Erro original: ${
          err instanceof Error ? err.message : String(err)
        }`,
    );
  }
}

/**
 * Grava o resultado (SUCCESS/ERROR/INDETERMINADO) de uma requisição de integração.
 *
 * Exportada (C18) para ser reaproveitada por outras operações de efeito
 * único no Base ERP — hoje `createSalesOrder` aqui e `EMIT_INVOICE` em
 * app/actions/notas-fiscais.ts — que precisam do mesmo padrão de trava por
 * (operation, entityId) sem duplicar esta gravação.
 *
 * `INDETERMINADO` (C20) é o status quando não dá pra saber se o Base ERP
 * processou a solicitação (falha de rede/timeout, ou 502/503/504 depois de
 * esgotar as tentativas) — distinto de `ERROR`, que significa que o Base ERP
 * respondeu recusando. `status` é `text` puro no schema, não `pgEnum`, então
 * este quarto valor não exige migração.
 *
 * I-5 — SUCCESS é TERMINAL: nenhuma gravação posterior o sobrescreve.
 *
 * O webhook (`liberarTravaEmissaoSeIndeterminada`) é cuidadoso em nunca pisar
 * numa trava que já está em SUCCESS ou ERROR; esta função não tinha a guarda
 * simétrica e o resultado era este: a tentativa 1 estoura no timeout de 30s
 * mas o Base ERP processou → o webhook chega e move a trava de PENDING para
 * SUCCESS → a tentativa 2 do retry recebe 422 ("já existe nota para este
 * pedido") → gravávamos ERROR POR CIMA do SUCCESS do webhook, e a trava
 * voltava a liberar um novo retry — que geraria uma segunda NF-e.
 *
 * A regra escrita a partir das transições legítimas da trava, não como
 * remendo pontual:
 *   PENDING → SUCCESS | ERROR | INDETERMINADO   (quem segura a trava registra
 *                                                o resultado da sua tentativa)
 *   ERROR   → PENDING                           (aquisição de retry, C-3)
 *   ERROR/INDETERMINADO → SUCCESS               (retry que deu certo, ou a
 *                                                reconciliação do webhook)
 *   SUCCESS → (nada)                            ← a guarda desta função
 * Ou seja: o único estado do qual NÃO se sai é SUCCESS, porque ele é a única
 * prova que temos de que o Base ERP aceitou a operação de efeito único.
 *
 * Devolve `true` quando gravou e `false` quando a guarda recusou — o chamador
 * pode usar isso para saber que a trava já está resolvida por outra via.
 */
export async function registrarResultado(
  operation: string,
  entityId: string,
  dados: {
    requestPayload?: unknown;
    responsePayload?: unknown;
    httpStatus?: number;
    status: 'SUCCESS' | 'ERROR' | 'INDETERMINADO';
    durationMs?: number;
  },
): Promise<boolean> {
  const linhas = await db
    .update(integracaoRequisicoes)
    .set({ ...dados, updatedAt: new Date() })
    .where(
      and(
        eq(integracaoRequisicoes.operation, operation),
        eq(integracaoRequisicoes.entityId, entityId),
        ne(integracaoRequisicoes.status, 'SUCCESS'),
      ),
    )
    .returning({ id: integracaoRequisicoes.id });

  return linhas.length > 0;
}

/**
 * C-3 — adquire a trava para um retry, movendo a linha de ERROR para PENDING
 * com um update CONDICIONAL, antes de qualquer chamada remota.
 *
 * O problema que isto fecha: quando a trava estava em ERROR, `emitirNfeAction`
 * chamava `emitirNfe` sem devolver a linha para PENDING. Durante toda a
 * chamada remota (até ~90s com os 3 retries do client) a linha continuava
 * dizendo ERROR — e ERROR é justamente o estado que autoriza um novo retry.
 * Bastava `registrarResultado(SUCCESS)` falhar por um erro transitório de
 * banco para o operador clicar de novo, passar direto e mandar uma SEGUNDA
 * NF-e para a SEFAZ. Na primeira emissão isso não acontecia porque a linha
 * nascia PENDING e permanecia assim durante a chamada; no retry, não.
 *
 * Por que uma função própria e não `registrarResultado(status: 'PENDING')`:
 * `registrarResultado` é uma gravação de RESULTADO — incondicional quanto à
 * origem e sem valor de retorno útil. Aquisição é um compare-and-set: precisa
 * casar o status atual e só é válida se afetar exatamente uma linha. Abrir o
 * union de `registrarResultado` para 'PENDING' permitiria a qualquer chamador
 * carimbar PENDING por cima de um SUCCESS — exatamente a classe de bug do
 * I-5, no sentido inverso.
 *
 * Interação com o webhook: `liberarTravaEmissaoSeIndeterminada` move travas
 * PENDING/INDETERMINADO para SUCCESS. Uma linha recém-adquirida por esta
 * função PODE ser movida para SUCCESS por baixo, com a chamada em voo — e
 * isso é CORRETO, não um problema: o webhook só dispara depois que o Base ERP
 * aceitou a solicitação, então SUCCESS é a verdade. Nesse caso (a) uma
 * segunda chamada concorrente encontra SUCCESS e cai no ramo de cura, sem
 * emitir de novo, e (b) se a nossa chamada em voo terminar em erro,
 * `registrarResultado` NÃO rebaixa o SUCCESS (guarda do I-5). Em nenhum dos
 * caminhos a liberação por baixo produz uma segunda emissão.
 */
export async function adquirirTravaParaRetry(
  operation: string,
  entityId: string,
): Promise<boolean> {
  const linhas = await db
    .update(integracaoRequisicoes)
    .set({ status: 'PENDING', updatedAt: new Date() })
    .where(
      and(
        eq(integracaoRequisicoes.provider, 'BASE_ERP'),
        eq(integracaoRequisicoes.operation, operation),
        eq(integracaoRequisicoes.entityId, entityId),
        eq(integracaoRequisicoes.status, 'ERROR'),
      ),
    )
    .returning({ id: integracaoRequisicoes.id });

  // Exatamente 1: zero significa que outra chamada já adquiriu (ou que a
  // linha saiu de ERROR por outra via) e mais de uma seria um estado
  // impossível dado o unique (provider, operation, entity_id) — em dúvida,
  // não prosseguir é a única opção segura diante de uma NF-e duplicada.
  return linhas.length === 1;
}

/**
 * Cria o pedido de venda no Base ERP a partir de uma venda interna.
 *
 * Sincroniza cliente e produtos sob demanda antes de montar o payload, porque
 * o pedido exige os IDs do Base, não os nossos.
 */
export async function criarPedidoVenda(vendaId: string): Promise<string> {
  const [venda] = await db
    .select()
    .from(vendas)
    .where(eq(vendas.id, vendaId))
    .limit(1);

  if (!venda) {
    throw new Error(`Venda ${vendaId} não encontrada.`);
  }

  // Já existe pedido: nada a fazer. Idempotência no nível do domínio.
  if (venda.baseSalesOrderId) {
    return venda.baseSalesOrderId;
  }

  if (!venda.clienteId) {
    throw new Error(
      `Venda ${venda.numero} não tem cliente vinculado. ` +
        `A NF-e exige um destinatário.`,
    );
  }

  const itens = await db
    .select()
    .from(vendaItens)
    .where(eq(vendaItens.vendaId, vendaId))
    .orderBy(asc(vendaItens.ordem));

  if (itens.length === 0) {
    throw new VendaSemItensError(venda.numero);
  }

  const customerId = await sincronizarCliente(venda.clienteId);

  const orderItems: BaseSalesOrderItemInput[] = [];
  for (const item of itens) {
    const productId = await sincronizarProduto(item.produtoId);
    orderItems.push({
      productId: Number(productId),
      unitPrice: Number(item.precoUnitario),
      quantity: Number(item.quantidade),
    });
  }

  const { chave, jaExecutada, responseAnterior } =
    await obterOuCriarIdempotencyKey(OPERACAO_PEDIDO, vendaId);

  // A operação já rodou com sucesso antes: reaproveita o id sem nova chamada
  // ao Base ERP (evitar duplicar o pedido remoto continua sendo a prioridade —
  // C11b proíbe repetir a chamada remota, não a gravação local).
  if (jaExecutada && responseAnterior) {
    const anterior = responseAnterior as BaseEntityResponse;
    const baseSalesOrderIdAnterior = idUtilizavel(anterior?.id);

    if (!baseSalesOrderIdAnterior) {
      throw new Error(
        `Requisição de "${OPERACAO_PEDIDO}" da venda ${venda.numero} está marcada ` +
          `como concluída com sucesso, mas o response salvo não tem um id ` +
          `utilizável. Verifique o registro em integracao_requisicoes.`,
      );
    }

    // C15: a última vez que este pedido tentou gravar localmente pode ter
    // falhado (é exatamente o cenário do C11b) — a coluna fica null para
    // sempre se este atalho simplesmente devolver o id sem tentar de novo.
    // Uma única tentativa de cura local, sem repetir a chamada remota.
    if (!venda.baseSalesOrderId) {
      await gravarBaseSalesOrderId(
        vendaId,
        venda.numero,
        baseSalesOrderIdAnterior,
      );
    }

    return baseSalesOrderIdAnterior;
  }

  const payload: BaseSalesOrderInput = {
    number: venda.numero,
    issueDate: new Date().toISOString().slice(0, 10),
    customerId: Number(customerId),
    externalReference: `VENDA-${String(venda.numero).padStart(6, '0')}`,
    // Venda de balcão/retirada é o caso padrão desta operação. Frete com
    // transportadora exige campos que não estão no cadastro hoje.
    typeOfShipping: 'SEM_FRETE',
    orderItems,
  };

  let data: BaseEntityResponse;
  let status: number;
  let durationMs: number;

  try {
    const resultado = await baseRequest<BaseEntityResponse>(
      '/api/v1/salesOrders',
      {
        method: 'POST',
        body: JSON.stringify(payload),
        idempotencyKey: chave,
      },
    );
    data = resultado.data;
    status = resultado.status;
    durationMs = resultado.durationMs;
  } catch (err) {
    await registrarResultado(OPERACAO_PEDIDO, vendaId, {
      requestPayload: payload,
      responsePayload:
        err instanceof BaseErpError ? (err.body as object) : String(err),
      httpStatus: err instanceof BaseErpError ? err.status : 0,
      status: 'ERROR',
    });
    throw err;
  }

  // 2xx sem id utilizável: gravar `String(undefined)` criaria um
  // "undefined" persistido que satisfaria o short-circuit de idempotência
  // para sempre, como se o pedido tivesse sido criado de fato.
  const baseSalesOrderId = idUtilizavel(data?.id);

  if (!baseSalesOrderId) {
    await registrarResultado(OPERACAO_PEDIDO, vendaId, {
      requestPayload: payload,
      responsePayload: data,
      httpStatus: status,
      status: 'ERROR',
    });
    throw new Error(
      `Base ERP aceitou o pedido da venda ${venda.numero} mas não devolveu um id. ` +
        `A criação não pode continuar sem ele.`,
    );
  }

  await registrarResultado(OPERACAO_PEDIDO, vendaId, {
    requestPayload: payload,
    responsePayload: data,
    httpStatus: status,
    status: 'SUCCESS',
    durationMs,
  });

  await gravarBaseSalesOrderId(vendaId, venda.numero, baseSalesOrderId);

  return baseSalesOrderId;
}
