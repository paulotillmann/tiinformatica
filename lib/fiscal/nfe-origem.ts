// Carrega do banco a origem de uma NF-e (venda) no formato que
// `prepararNfeVenda` espera. Só lê. Recebe o executor para rodar dentro da
// transação de quem chama (na emissão, a mesma que trava a venda).

import { asc, eq } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js';
import type * as schema from '@/db/schema';
import { vendas, vendaItens } from '@/db/schema/vendas';
import { clientes } from '@/db/schema/clientes';
import { produtos } from '@/db/schema/produtos';
import { formasPagamento } from '@/db/schema/formas-pagamento';
import { fiscalConfiguracoes } from '@/db/schema/fiscal';
import type { OrigemVendaNfe } from './nfe-payload';

/** `db` ou a `tx` de uma transação do Drizzle. */
export type ExecutorDb = PgDatabase<PostgresJsQueryResultHKT, typeof schema>;

/** null quando a venda não existe. */
export async function carregarOrigemVenda(exec: ExecutorDb, vendaId: string): Promise<OrigemVendaNfe | null> {
  const [venda] = await exec
    .select({
      id: vendas.id,
      numero: vendas.numero,
      tipo: vendas.tipo,
      status: vendas.status,
      ativo: vendas.ativo,
      clienteId: vendas.clienteId,
      formaPagamentoId: vendas.formaPagamentoId,
      subtotal: vendas.subtotal,
      descontoValor: vendas.descontoValor,
      acrescimo: vendas.acrescimo,
      valorFrete: vendas.valorFrete,
      valorTotal: vendas.valorTotal,
      finalidadeCompra: vendas.finalidadeCompra,
    })
    .from(vendas)
    .where(eq(vendas.id, vendaId))
    .limit(1);
  if (!venda) return null;

  const [cliente] = venda.clienteId
    ? await exec
        .select({
          id: clientes.id,
          tipoPessoa: clientes.tipoPessoa,
          nomeRazaoSocial: clientes.nomeRazaoSocial,
          cpfCnpj: clientes.cpfCnpj,
          rgIe: clientes.rgIe,
          contribuinte: clientes.contribuinte,
          cep: clientes.cep,
          endereco: clientes.endereco,
          numero: clientes.numero,
          complemento: clientes.complemento,
          bairro: clientes.bairro,
          cidade: clientes.cidade,
          estado: clientes.estado,
          ibge: clientes.ibge,
          email: clientes.email,
        })
        .from(clientes)
        .where(eq(clientes.id, venda.clienteId))
        .limit(1)
    : [];

  const linhas = await exec
    .select({
      item: {
        id: vendaItens.id,
        ordem: vendaItens.ordem,
        produtoId: vendaItens.produtoId,
        produtoDescricao: vendaItens.produtoDescricao,
        produtoUnidade: vendaItens.produtoUnidade,
        quantidade: vendaItens.quantidade,
        precoUnitario: vendaItens.precoUnitario,
        descontoItemValor: vendaItens.descontoItemValor,
        valorTotalItem: vendaItens.valorTotalItem,
      },
      produto: {
        id: produtos.id,
        codigo: produtos.codigo,
        codigoEan: produtos.codigoEan,
        ncm: produtos.ncm,
        cest: produtos.cest,
        csosn: produtos.csosn,
        cfop: produtos.cfop,
        cstPisCofins: produtos.cstPisCofins,
        origem: produtos.origem,
      },
    })
    .from(vendaItens)
    .leftJoin(produtos, eq(vendaItens.produtoId, produtos.id))
    .where(eq(vendaItens.vendaId, vendaId))
    .orderBy(asc(vendaItens.ordem), asc(vendaItens.id));

  const [formaPagamento] = venda.formaPagamentoId
    ? await exec
        .select({ id: formasPagamento.id, nome: formasPagamento.nome, tipo: formasPagamento.tipo })
        .from(formasPagamento)
        .where(eq(formasPagamento.id, venda.formaPagamentoId))
        .limit(1)
    : [];

  // Só metadados do emitente: nada de certificado nem resultado de teste.
  const [emitente] = await exec
    .select({
      id: fiscalConfiguracoes.id,
      ativo: fiscalConfiguracoes.ativo,
      ambiente: fiscalConfiguracoes.ambiente,
      cnpj: fiscalConfiguracoes.cnpj,
      razaoSocial: fiscalConfiguracoes.razaoSocial,
      inscricaoEstadual: fiscalConfiguracoes.inscricaoEstadual,
      crt: fiscalConfiguracoes.crt,
      serieNfe: fiscalConfiguracoes.serieNfe,
      naturezaOperacaoPadrao: fiscalConfiguracoes.naturezaOperacaoPadrao,
      uf: fiscalConfiguracoes.uf,
      codigoMunicipioIbge: fiscalConfiguracoes.codigoMunicipioIbge,
    })
    .from(fiscalConfiguracoes)
    .where(eq(fiscalConfiguracoes.ativo, true))
    .limit(1);

  return {
    venda,
    cliente: cliente ?? null,
    itens: linhas.map((l) => ({ item: l.item, produto: l.produto })),
    formaPagamento: formaPagamento ?? null,
    emitente: emitente ?? null,
  };
}
