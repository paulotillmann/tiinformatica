import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { produtos } from '@/db/schema/produtos';
import { baseRequest } from './client';
import type { BaseProductInput, BaseEntityResponse } from './types';

export class ProdutoSemNcmError extends Error {
  constructor(descricao: string, motivo: string) {
    super(`Produto "${descricao}": ${motivo}`);
    this.name = 'ProdutoSemNcmError';
  }
}

/**
 * Valida o NCM antes de subir o produto.
 *
 * O §9 Etapa 2 é explícito: "Não usar NCM fictício em produção". Um NCM errado
 * não é rejeitado pelo Base ERP — ele é rejeitado pela SEFAZ, depois, de forma
 * assíncrona, quando a nota já foi solicitada. Barrar aqui transforma um erro
 * fiscal tardio em uma mensagem imediata na tela.
 */
function validarNcm(ncm: string | null, descricao: string): string {
  if (!ncm) {
    throw new ProdutoSemNcmError(
      descricao,
      'NCM não preenchido. Cadastre o NCM correto antes de emitir NF-e.',
    );
  }
  const limpo = ncm.replace(/\D/g, '');
  if (limpo.length !== 8) {
    throw new ProdutoSemNcmError(
      descricao,
      `NCM "${ncm}" é inválido — precisa ter 8 dígitos.`,
    );
  }
  if (limpo === '00000000') {
    throw new ProdutoSemNcmError(
      descricao,
      'NCM 00000000 é fictício e não pode ser usado em nota real.',
    );
  }
  return limpo;
}

/**
 * Garante que o produto existe no Base ERP e devolve o id externo.
 * Lazy, igual a sincronizarCliente.
 */
export async function sincronizarProduto(produtoId: string): Promise<string> {
  const [produto] = await db
    .select()
    .from(produtos)
    .where(eq(produtos.id, produtoId))
    .limit(1);

  if (!produto) {
    throw new Error(`Produto ${produtoId} não encontrado.`);
  }

  if (produto.baseProductId) {
    return produto.baseProductId;
  }

  const ncm = validarNcm(produto.ncm, produto.descricao);

  const payload: BaseProductInput = {
    name: produto.descricao,
    code: `PROD-${produto.codigo}`,
    ncm,
    unit: produto.unidadeMedida,
    // numeric do Drizzle chega como string — a API espera número.
    salePrice: Number(produto.precoVenda ?? '0'),
    externalReference: `PRODUTO-${produto.codigo}`,
  };

  const { data } = await baseRequest<BaseEntityResponse>('/api/v1/products', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

  if (data?.id === undefined || data?.id === null || String(data.id).trim() === '') {
    throw new Error(
      `Base ERP aceitou o produto "${produto.descricao}" mas não devolveu um id. ` +
        `A sincronização não pode continuar sem ele.`,
    );
  }

  const baseProductId = String(data.id);

  try {
    await db
      .update(produtos)
      .set({ baseProductId, updatedAt: new Date() })
      .where(eq(produtos.id, produtoId));
  } catch (err) {
    // O registro JÁ existe no Base ERP, mas não conseguimos guardar o id aqui.
    // Sem esta mensagem a próxima tentativa criaria um segundo produto no ERP
    // fiscal, silenciosamente. O operador precisa vincular o id à mão.
    throw new Error(
      `Produto "${produto.descricao}" foi criado no Base ERP com o id ` +
        `${baseProductId}, mas não foi possível gravar esse id no banco local. ` +
        `Vincule manualmente antes de emitir NF-e para este produto, ou uma ` +
        `segunda via será criada no ERP. Erro original: ${
          err instanceof Error ? err.message : String(err)
        }`,
    );
  }

  return baseProductId;
}
