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

  const baseProductId = String(data.id);

  await db
    .update(produtos)
    .set({ baseProductId, updatedAt: new Date() })
    .where(eq(produtos.id, produtoId));

  return baseProductId;
}
