// Seed de venda para os testes com banco descartável (E3/E4). Dados fiscais
// ARTIFICIAIS, só para teste estrutural — não são a classificação real.

import { eq } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import type * as schema from '@/db/schema';
import { fiscalConfiguracoes } from '@/db/schema/fiscal';
import { vendas, vendaItens } from '@/db/schema/vendas';
import { clientes } from '@/db/schema/clientes';
import { produtos } from '@/db/schema/produtos';
import { formasPagamento } from '@/db/schema/formas-pagamento';
import type { RegrasOperacaoNfe } from '@/lib/fiscal/nfe-payload';

type Db = PostgresJsDatabase<typeof schema>;

// Decisões fiscais da operação SÓ PARA TESTE (o consumidor final vem da
// finalidade da compra gravada na venda).
export const REGRAS_TESTE: RegrasOperacaoNfe = { presencaComprador: 1 };
export const ATOR_TESTE = { userId: 'user-teste', userName: 'Teste', userEmail: 'teste@exemplo.com', ipAddress: '127.0.0.1', userAgent: 'vitest' };
export const CNPJ_CLIENTE_TESTE = '11222333000181';

export async function seedFiscal(db: Db, sql: { unsafe(q: string): Promise<unknown> }) {
  // Constraint que em produção existe fora das migrations: auditoria com acao
  // inválida derruba a transação — os testes precisam enxergar isso.
  await sql.unsafe(`ALTER TABLE audit_logs ADD CONSTRAINT audit_logs_acao_check CHECK (acao IN ('INSERT','UPDATE','DELETE','LOGIN','LOGOFF'))`);
  await db.insert(fiscalConfiguracoes).values({
    cnpj: '11444777000161', razaoSocial: 'EMITENTE TESTE LTDA', inscricaoEstadual: '0019876540011', crt: 1,
    serieNfe: 1, naturezaOperacaoPadrao: 'VENDA DE MERCADORIA', cep: '30130010', logradouro: 'RUA TESTE',
    numero: '1', bairro: 'CENTRO', cidade: 'BELO HORIZONTE', codigoMunicipioIbge: '3106200', uf: 'MG',
  });
}

/** Venda APROVADA nova, com produtos e forma de pagamento próprios (isolamento entre testes). */
export async function criarVenda(
  db: Db,
  opcoes: { cfop?: string | null; tipoPagamento?: string; finalidadeCompra?: 'USO_PROPRIO' | 'REVENDA' | null } = {},
) {
  const [cli] = await db.insert(clientes).values({
    tipoPessoa: 'PJ', nomeRazaoSocial: 'CLIENTE TESTE LTDA', cpfCnpj: '11.222.333/0001-81', rgIe: '0012345670099',
    contribuinte: true, cep: '30130-010', endereco: 'AVENIDA TESTE', numero: '100', bairro: 'CENTRO',
    cidade: 'BELO HORIZONTE', estado: 'MG', ibge: '3106200',
  }).onConflictDoNothing().returning();
  const cliente = cli ?? (await db.select().from(clientes).where(eq(clientes.cpfCnpj, '11.222.333/0001-81')))[0];
  const [p1, p2] = await db.insert(produtos).values([
    { descricao: 'NOTEBOOK TESTE', ncm: '84713012', cfop: opcoes.cfop === undefined ? '5102' : opcoes.cfop, csosn: '102', cstPisCofins: '07', origem: '0', estoqueAtual: '10.000' },
    { descricao: 'CADEIRA TESTE', ncm: '94032090', cfop: '5102', csosn: '102', cstPisCofins: '07', origem: '0', estoqueAtual: '10.000' },
  ]).returning();
  const [fp] = await db.insert(formasPagamento).values({ nome: 'PAGAMENTO TESTE', tipo: opcoes.tipoPagamento ?? 'Boleto' }).returning();
  const [v] = await db.insert(vendas).values({
    tipo: 'PRE_VENDA', status: 'APROVADA', clienteId: cliente.id, clienteNome: cliente.nomeRazaoSocial,
    formaPagamentoId: fp.id, subtotal: '1480.00', valorTotal: '1480.00',
    finalidadeCompra: opcoes.finalidadeCompra === undefined ? 'USO_PROPRIO' : opcoes.finalidadeCompra,
  }).returning();
  await db.insert(vendaItens).values([
    { vendaId: v.id, produtoId: p1.id, produtoDescricao: 'NOTEBOOK TESTE', quantidade: '2.000', precoUnitario: '600.00', valorTotalItem: '1200.00', ordem: 0 },
    { vendaId: v.id, produtoId: p2.id, produtoDescricao: 'CADEIRA TESTE', quantidade: '2.000', precoUnitario: '140.00', valorTotalItem: '280.00', ordem: 1 },
  ]);
  return { vendaId: v.id, clienteId: cliente.id, produto1: p1.id };
}

/**
 * Hash da preparação ATUAL da venda de um documento — o que a prévia do
 * reenvio mostraria (E5.1). Sem preparação válida, um hash de formato válido
 * que não confere com nada.
 */
export async function hashAtualDoDocumento(db: Db, documentoId: string): Promise<string> {
  const { nfeDocumentos } = await import('@/db/schema/fiscal');
  const { prepararNfeServico } = await import('@/lib/fiscal/nfe-servico');
  const { gatewayDesativado } = await import('@/lib/fiscal/nfe-gateway');
  const [d] = await db.select({ vendaId: nfeDocumentos.origemId }).from(nfeDocumentos).where(eq(nfeDocumentos.id, documentoId));
  if (!d) return 'f'.repeat(64);
  const r = await prepararNfeServico({ db, gateway: gatewayDesativado, ator: ATOR_TESTE, regras: REGRAS_TESTE, emissaoAutorizada: false }, d.vendaId);
  return r.success && r.data.payloadHash ? r.data.payloadHash : 'f'.repeat(64);
}
