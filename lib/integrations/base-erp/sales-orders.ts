import { and, eq, asc } from 'drizzle-orm';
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
    };
  }

  const [inserido] = await db
    .insert(integracaoRequisicoes)
    .values({
      provider: 'BASE_ERP',
      operation,
      idempotencyKey: crypto.randomUUID(),
      entityId,
      status: 'PENDING',
    })
    .returning();

  return { chave: inserido.idempotencyKey, jaExecutada: false, responseAnterior: null };
}

async function registrarResultado(
  operation: string,
  entityId: string,
  dados: {
    requestPayload?: unknown;
    responsePayload?: unknown;
    httpStatus?: number;
    status: 'SUCCESS' | 'ERROR';
    durationMs?: number;
  },
): Promise<void> {
  await db
    .update(integracaoRequisicoes)
    .set({ ...dados, updatedAt: new Date() })
    .where(
      and(
        eq(integracaoRequisicoes.operation, operation),
        eq(integracaoRequisicoes.entityId, entityId),
      ),
    );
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

  // A operação já rodou com sucesso antes: reaproveita o id sem nova chamada.
  if (jaExecutada && responseAnterior) {
    const anterior = responseAnterior as BaseEntityResponse;
    return String(anterior.id);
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
  if (data?.id === undefined || data?.id === null || String(data.id).trim() === '') {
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

  const baseSalesOrderId = String(data.id);

  await registrarResultado(OPERACAO_PEDIDO, vendaId, {
    requestPayload: payload,
    responsePayload: data,
    httpStatus: status,
    status: 'SUCCESS',
    durationMs,
  });

  try {
    await db
      .update(vendas)
      .set({ baseSalesOrderId, updatedAt: new Date() })
      .where(eq(vendas.id, vendaId));
  } catch (err) {
    // O pedido JÁ existe no Base ERP, mas não conseguimos guardar o id aqui.
    // Sem esta mensagem a próxima tentativa criaria um segundo pedido no ERP
    // fiscal, silenciosamente. O operador precisa vincular o id à mão.
    throw new Error(
      `Pedido da venda ${venda.numero} foi criado no Base ERP com o id ` +
        `${baseSalesOrderId}, mas não foi possível gravar esse id no banco local. ` +
        `Vincule manualmente antes de emitir NF-e para esta venda, ou um ` +
        `segundo pedido será criado no ERP. Erro original: ${
          err instanceof Error ? err.message : String(err)
        }`,
    );
  }

  return baseSalesOrderId;
}
