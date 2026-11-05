// @vitest-environment node
//
// E5 — leitura da tela /nfe (lib/fiscal/nfe-painel.ts) contra o Postgres
// DESCARTÁVEL: lista, indicadores, detalhe com tentativas e eventos, vendas
// elegíveis, visão da preparação e as ações que a tela pode oferecer. Nenhuma
// chamada sai para a rede (gateway de teste da E3).

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, sql as dsql } from 'drizzle-orm';
import * as schema from '@/db/schema';
import { nfeDocumentos } from '@/db/schema/fiscal';
import { vendas } from '@/db/schema/vendas';
import { produtos } from '@/db/schema/produtos';
import {
  consultarStatusNfeServico,
  emitirNfeHomologacaoServico,
  prepararNfeServico,
  reenviarNfeAposErroServico,
  type ContextoNfe,
} from '@/lib/fiscal/nfe-servico';
import { criarGatewayMock, respostas, type GatewayMock } from '@/lib/fiscal/nfe-gateway-mock';
import { gatewayDesativado, type GatewayNfe } from '@/lib/fiscal/nfe-gateway';
import {
  categoriaOcorrencia,
  detalharNfeVenda,
  listarPainelNfe,
  listarVendasElegiveisNfe,
  mascaraDocumento,
  visaoPreparacao,
} from '@/lib/fiscal/nfe-painel';
import { criarBancoDescartavel, temBancoDescartavel, type BancoDescartavel } from '../helpers/banco-descartavel';
import { ATOR_TESTE, CNPJ_CLIENTE_TESTE, REGRAS_TESTE, criarVenda as criarVendaFixture, seedFiscal, hashAtualDoDocumento } from '../helpers/fixture-venda';

describe('apresentação segura (sem banco)', () => {
  it('máscara de CPF/CNPJ não deixa o documento inteiro', () => {
    expect(mascaraDocumento('11222333000181')).toBe('11.***.***/0001-81');
    expect(mascaraDocumento('11.222.333/0001-81')).toBe('11.***.***/0001-81');
    expect(mascaraDocumento('12345678901')).toBe('***.456.789-**');
    expect(mascaraDocumento(null)).toBeNull();
  });
  it('categoria das pendências sai do código que a preparação devolve', () => {
    expect(categoriaOcorrencia('VENDA_STATUS')).toBe('VENDA');
    expect(categoriaOcorrencia('DEST_IE_INCONSISTENTE')).toBe('CLIENTE');
    expect(categoriaOcorrencia('ITEM_CFOP_AUSENTE')).toBe('PRODUTO');
    expect(categoriaOcorrencia('PAGAMENTO_PIX_INDEFINIDO')).toBe('PAGAMENTO');
    expect(categoriaOcorrencia('CONSUMIDOR_FINAL_INDEFINIDO')).toBe('OPERACAO_FISCAL');
    expect(categoriaOcorrencia('OPERACAO_INTERESTADUAL')).toBe('OPERACAO_FISCAL');
    expect(categoriaOcorrencia('EMITENTE_AUSENTE')).toBe('EMITENTE');
    expect(categoriaOcorrencia('ALGO_NOVO')).toBe('OUTROS');
  });
});

describe.skipIf(!temBancoDescartavel)('E5 — leitura da tela /nfe (Postgres descartável)', { timeout: 30_000 }, () => {
  let banco: BancoDescartavel;
  const ctx = (gateway: GatewayNfe, regras = REGRAS_TESTE): ContextoNfe => ({ db: banco.db, gateway, ator: ATOR_TESTE, regras, emissaoAutorizada: true });
  const op = (gateway: GatewayNfe, podeConciliar = true) => ({ gatewayModo: gateway.modo, podeConciliar, emissaoAutorizada: true });

  beforeAll(async () => {
    banco = await criarBancoDescartavel();
    await seedFiscal(banco.db, banco.sql);
  }, 120_000);
  afterAll(async () => { await banco?.encerrar(); }, 60_000);

  async function emitido(g: GatewayMock) {
    const { vendaId } = await criarVendaFixture(banco.db);
    const prep = await prepararNfeServico(ctx(g), vendaId);
    const hash = prep.success ? prep.data.payloadHash! : '';
    const r = await emitirNfeHomologacaoServico(ctx(g), vendaId, hash);
    if (!r.success) throw new Error(r.error);
    return { vendaId, id: r.data.documento.id };
  }

  it('2/9. banco sem NF-e: painel vazio, indicadores zerados, configuração não validada, emissão indisponível', async () => {
    const p = await listarPainelNfe(banco.db, op(gatewayDesativado));
    expect(p).toMatchObject({
      linhas: [],
      indicadores: { total: 0, autorizadas: 0, emProcessamento: 0, comErro: 0, conciliacaoNecessaria: 0, canceladas: 0 },
      configuracao: { ambiente: 'homologacao', validada: false, validadaEm: null },
      emissaoHabilitada: false,
      truncado: false,
    });
  });

  it('5–9. preparação: visão sem payload/snapshot; bloqueios categorizados; emissão indisponível sem a chave', async () => {
    const { vendaId } = await criarVendaFixture(banco.db, { cfop: null });
    const r = await prepararNfeServico(ctx(gatewayDesativado, {}), vendaId);
    if (!r.success) throw new Error(r.error);
    const v = await visaoPreparacao(banco.db, r.data, op(gatewayDesativado));
    expect(v.venda).toMatchObject({ id: vendaId, clienteNome: 'CLIENTE TESTE LTDA', clienteDocumento: '11.***.***/0001-81', quantidadeItens: 2 });
    expect(v).toMatchObject({ formaPagamento: 'PAGAMENTO TESTE', ambiente: 'homologacao', naturezaOperacao: 'VENDA DE MERCADORIA' });
    const cats = new Set(v.bloqueios.map((b) => b.categoria));
    expect(cats).toContain('PRODUTO'); // CFOP ausente
    expect(cats).toContain('OPERACAO_FISCAL'); // consumidor final/presença sem regra
    expect(v.bloqueios.find((b) => b.codigo === 'ITEM_CFOP_AUSENTE')).toMatchObject({ categoria: 'PRODUTO', item: 1 });
    expect(v.avisos.length).toBeGreaterThan(0);
    expect(v.emissao).toEqual({ permitido: false, motivo: 'Existem pendências fiscais que precisam ser corrigidas antes da emissão.' });
    expect(v.payloadHash).toBeNull();
    const json = JSON.stringify(v);
    for (const proibido of ['"snapshot"', '"payload"', '"items"', '"dest"', CNPJ_CLIENTE_TESTE, '11.222.333/0001-81', 'emitente":{', 'NOTEBOOK']) {
      expect(json).not.toContain(proibido);
    }

    // sem pendências, mas NFE_EMISSAO_HABILITADA ausente (gateway desativado): continua indisponível
    const ok = await criarVendaFixture(banco.db);
    const r2 = await prepararNfeServico(ctx(gatewayDesativado), ok.vendaId);
    const v2 = await visaoPreparacao(banco.db, r2.success ? r2.data : (null as never), op(gatewayDesativado));
    expect(v2.bloqueios).toEqual([]);
    expect(v2.payloadHash).toMatch(/^[0-9a-f]{64}$/);
    expect(v2.emissao).toEqual({ permitido: false, motivo: 'A integração com a Notaas ainda não está habilitada neste ambiente.' });
    expect(await emitirNfeHomologacaoServico(ctx(gatewayDesativado), ok.vendaId, v2.payloadHash!)).toMatchObject({ success: false, codigo: 'INTEGRACAO_DESATIVADA' });
    expect((await banco.db.select().from(nfeDocumentos).where(eq(nfeDocumentos.origemId, ok.vendaId)))).toHaveLength(0);
  });

  it('vendas elegíveis: só tipo/status que a preparação aceita; mostra a NF-e existente', async () => {
    const { vendaId: aprovada } = await criarVendaFixture(banco.db);
    const { vendaId: orcamento } = await criarVendaFixture(banco.db);
    await banco.db.update(vendas).set({ tipo: 'ORCAMENTO' }).where(eq(vendas.id, orcamento));
    const { vendaId: cancelada } = await criarVendaFixture(banco.db);
    await banco.db.update(vendas).set({ status: 'CANCELADA' }).where(eq(vendas.id, cancelada));
    const { vendaId: comNota } = await emitido(criarGatewayMock());
    const lista = await listarVendasElegiveisNfe(banco.db);
    const ids = lista.map((v) => v.id);
    expect(ids).toContain(aprovada);
    expect(ids).not.toContain(orcamento);
    expect(ids).not.toContain(cancelada);
    expect(lista.find((v) => v.id === comNota)?.nfe).toMatchObject({ status: 'queued', situacao: 'NA_FILA_NOTAAS', tentativa: 1 });
    expect(lista.find((v) => v.id === aprovada)?.nfe).toBeNull();
  });

  it('11–20. situações e ações que a tela pode oferecer, vindas das regras do serviço', async () => {
    const g = criarGatewayMock({ status: respostas.status('issued') });
    const autorizada = await emitido(g);
    await consultarStatusNfeServico(ctx(g), autorizada.id);
    const incerta = await emitido(criarGatewayMock({ emitir: respostas.timeout() }));
    const erro = await emitido(criarGatewayMock({ emitir: respostas.rejeitada() }));

    const p = await listarPainelNfe(banco.db, op(g));
    const linha = (vendaId: string) => p.linhas.find((l) => l.vendaId === vendaId)!;
    expect(linha(autorizada.vendaId).atual).toMatchObject({
      status: 'issued', situacao: 'AUTORIZADA', numero: 42, serie: 1, codigoStatus: 100,
      acoes: { reenviar: { permitido: false }, conciliar: { permitido: false } },
    });
    expect(linha(autorizada.vendaId).atual.chaveAcesso).toMatch(/^\d{44}$/);
    expect(linha(autorizada.vendaId).atual.invoiceIdMascarado).toMatch(/…/);
    expect(linha(incerta.vendaId).atual).toMatchObject({
      situacao: 'CONCILIACAO_NECESSARIA', envioIncerto: true,
      acoes: { conciliar: { permitido: true }, reenviar: { permitido: false } },
    });
    expect(linha(erro.vendaId).atual).toMatchObject({ situacao: 'ERRO_CONFIRMADO', acoes: { reenviar: { permitido: true } } });
    expect(p.indicadores.autorizadas).toBeGreaterThanOrEqual(1);
    expect(p.indicadores.conciliacaoNecessaria).toBeGreaterThanOrEqual(1);
    expect(p.indicadores.comErro).toBeGreaterThanOrEqual(1);

    // 25/35. sem /admin/fiscal: a conciliação aparece indisponível
    const semFiscal = await listarPainelNfe(banco.db, op(g, false));
    expect(semFiscal.linhas.find((l) => l.vendaId === incerta.vendaId)!.atual.acoes.conciliar)
      .toEqual({ permitido: false, motivo: 'Seu perfil não tem acesso à conciliação fiscal.' });
    // sem a chave de emissão, reenviar também não é oferecido
    const desligado = await listarPainelNfe(banco.db, op(gatewayDesativado));
    expect(desligado.linhas.find((l) => l.vendaId === erro.vendaId)!.atual.acoes.reenviar.permitido).toBe(false);
  });

  it('28/29. histórico t1 → t2 → t3 completo; status repetido não duplica evento', async () => {
    const g = criarGatewayMock({ emitir: (n) => (n < 3 ? respostas.rejeitada() : respostas.aceita()), status: respostas.status('issued') });
    const { vendaId, id } = await emitido(g);
    const r2 = await reenviarNfeAposErroServico(ctx(g), id, 'segunda', await hashAtualDoDocumento(banco.db, id));
    const t2 = r2.success ? r2.data.novaTentativa!.id : '';
    const r3 = await reenviarNfeAposErroServico(ctx(g), t2, 'terceira', await hashAtualDoDocumento(banco.db, t2));
    const t3 = r3.success ? r3.data.novaTentativa!.id : '';
    for (let i = 0; i < 3; i++) await consultarStatusNfeServico(ctx(g), t3); // o mesmo "issued" chega de novo

    const d = await detalharNfeVenda(banco.db, vendaId, op(g));
    expect(d!.tentativas.map((t) => `${t.tentativa}:${t.status}`)).toEqual(['3:issued', '2:error', '1:error']);
    expect(d!.tentativas[1].acoes.reenviar).toMatchObject({ permitido: false, motivo: 'Já existe uma tentativa posterior para esta venda.' });
    expect(d!.eventos.filter((e) => e.evento === 'NFE_STATUS_ATUALIZADO')).toHaveLength(1);
    expect(d!.eventos.map((e) => e.evento)).toEqual(expect.arrayContaining(['NFE_EMISSAO_INICIADA', 'NFE_ERRO', 'NFE_NOVA_TENTATIVA', 'NFE_ENVIO_ACEITO']));
    expect(d!.eventos.every((e) => e.tentativa !== null)).toBe(true);
    const json = JSON.stringify(d);
    for (const proibido of ['payload', 'snapshot', 'chave_idempotencia', CNPJ_CLIENTE_TESTE]) expect(json).not.toContain(proibido);

    const p = await listarPainelNfe(banco.db, op(g));
    const linha = p.linhas.find((l) => l.vendaId === vendaId)!;
    expect(linha).toMatchObject({ quantidadeTentativas: 3, atual: { tentativa: 3, status: 'issued' } });
  });

  it('37–39. nada da leitura muda venda, estoque ou contas a receber', async () => {
    const antesVendas = await banco.db.select({ id: vendas.id, status: vendas.status, fat: vendas.dataFaturamento }).from(vendas).orderBy(vendas.id);
    const antesEstoque = await banco.db.select({ id: produtos.id, e: produtos.estoqueAtual }).from(produtos).orderBy(produtos.id);
    const g = criarGatewayMock();
    await listarPainelNfe(banco.db, op(g));
    for (const v of antesVendas) await detalharNfeVenda(banco.db, v.id, op(g));
    await listarVendasElegiveisNfe(banco.db);
    for (const v of antesVendas.slice(0, 3)) {
      const r = await prepararNfeServico(ctx(g), v.id);
      if (r.success) await visaoPreparacao(banco.db, r.data, op(g));
    }
    expect(await banco.db.select({ id: vendas.id, status: vendas.status, fat: vendas.dataFaturamento }).from(vendas).orderBy(vendas.id)).toEqual(antesVendas);
    expect(await banco.db.select({ id: produtos.id, e: produtos.estoqueAtual }).from(produtos).orderBy(produtos.id)).toEqual(antesEstoque);
    const [{ n }] = await banco.db.select({ n: dsql<number>`count(*)::int` }).from(schema.contasReceber);
    expect(n).toBe(0);
    expect(antesVendas.every((v) => v.status !== 'FATURADA' || v.fat === null)).toBe(true);
  });
});
