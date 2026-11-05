// @vitest-environment node
//
// E5.1 — o reenvio só cria t(n+1) se os dados fiscais forem EXATAMENTE os que
// a pessoa conferiu na prévia (mesmo payloadHash da E2/E3, recalculado no
// servidor com a venda travada). Postgres descartável; gateway de teste da
// E3 (nenhuma rede).

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { and, eq } from 'drizzle-orm';
import postgres from 'postgres';
import { nfeDocumentos } from '@/db/schema/fiscal';
import { vendas, vendaItens } from '@/db/schema/vendas';
import { clientes } from '@/db/schema/clientes';
import { produtos } from '@/db/schema/produtos';
import { auditLogs } from '@/db/schema/audit-logs';
import {
  consultarStatusNfeServico,
  emitirNfeHomologacaoServico,
  prepararNfeServico,
  reenviarNfeAposErroServico,
  type ContextoNfe,
} from '@/lib/fiscal/nfe-servico';
import { visaoPreparacao } from '@/lib/fiscal/nfe-painel';
import { criarGatewayMock, respostas, type GatewayMock } from '@/lib/fiscal/nfe-gateway-mock';
import { criarBancoDescartavel, temBancoDescartavel, type BancoDescartavel } from '../helpers/banco-descartavel';
import { ATOR_TESTE, REGRAS_TESTE, criarVenda, seedFiscal } from '../helpers/fixture-venda';

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!temBancoDescartavel)('E5.1 — hash da prévia protege o reenvio', { timeout: 30_000 }, () => {
  let banco: BancoDescartavel;
  const ctx = (g: GatewayMock): ContextoNfe => ({ db: banco.db, gateway: g, ator: ATOR_TESTE, regras: REGRAS_TESTE, emissaoAutorizada: true });

  beforeAll(async () => {
    banco = await criarBancoDescartavel();
    await seedFiscal(banco.db, banco.sql);
  }, 120_000);
  afterAll(async () => { await banco?.encerrar(); }, 60_000);

  const docs = (vendaId: string) => banco.db.select().from(nfeDocumentos).where(eq(nfeDocumentos.origemId, vendaId)).orderBy(nfeDocumentos.tentativa);
  const linha = async (id: string) => (await banco.db.select().from(nfeDocumentos).where(eq(nfeDocumentos.id, id)))[0];
  const auditoriaDe = (id: string) => banco.db.select().from(auditLogs).where(eq(auditLogs.registroId, id));

  /** t1 rejeitada pela Notaas (error, sem invoiceId); a próxima emissão é aceita. */
  async function t1EmErro() {
    const g = criarGatewayMock({ emitir: (n) => (n === 1 ? respostas.rejeitada() : respostas.aceita()) });
    const { vendaId, produto1, clienteId } = await criarVenda(banco.db);
    const prep = await prepararNfeServico(ctx(g), vendaId);
    const r = await emitirNfeHomologacaoServico(ctx(g), vendaId, prep.success ? prep.data.payloadHash! : '');
    if (!r.success) throw new Error(r.error);
    expect(r.data.documento.status).toBe('error');
    return { g, vendaId, produto1, clienteId, t1: r.data.documento.id };
  }

  /** O hash que a tela recebe na prévia do reenvio (mesma projeção da action). */
  async function hashDaPrevia(g: GatewayMock, vendaId: string) {
    const r = await prepararNfeServico(ctx(g), vendaId);
    if (!r.success) throw new Error(r.error);
    const visao = await visaoPreparacao(banco.db, r.data, { gatewayModo: g.modo, podeConciliar: true, emissaoAutorizada: true });
    return visao.payloadHash;
  }

  /** Prova de "nada aconteceu": t1 idêntica, sem t2, sem nova emissão, sem auditoria nova. */
  async function nadaMudou(g: GatewayMock, vendaId: string, t1: string, antes: Awaited<ReturnType<typeof linha>>, audAntes: number) {
    expect(await docs(vendaId)).toHaveLength(1);
    expect(await linha(t1)).toEqual(antes);
    expect(g.chamadas.emitir).toHaveLength(1);
    expect(await auditoriaDe(t1)).toHaveLength(audAntes);
  }

  it('A/N. mesmo hash da prévia → t2 criada e enviada; t1 fiscalmente idêntica', async () => {
    const { g, vendaId, t1 } = await t1EmErro();
    const h1 = await hashDaPrevia(g, vendaId);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    const antes = await linha(t1);
    const r = await reenviarNfeAposErroServico(ctx(g), t1, 'NCM conferido', h1!);
    expect(r).toMatchObject({ success: true, data: { resultado: 'NOVA_TENTATIVA', novaTentativa: { tentativa: 2, status: 'queued' } } });
    const [d1, d2] = await docs(vendaId);
    expect(d2).toMatchObject({ documentoAnteriorId: t1, payloadHash: h1 });
    expect(d1).toEqual(antes); // t1 sem invoiceId: nem status_consultado_em muda
    expect(g.chamadas.emitir).toHaveLength(2);
  });

  it('B/F. item alterado entre a prévia e a confirmação (NCM) → recusa; zero t2, zero emissão, t1 intacta', async () => {
    const { g, vendaId, produto1, t1 } = await t1EmErro();
    const h1 = await hashDaPrevia(g, vendaId);
    const antes = await linha(t1);
    const aud = (await auditoriaDe(t1)).length;
    await banco.db.update(produtos).set({ ncm: '84713019' }).where(eq(produtos.id, produto1));
    const r = await reenviarNfeAposErroServico(ctx(g), t1, 'reenviar', h1!);
    expect(r).toEqual({
      success: false,
      codigo: 'HASH_DIVERGENTE',
      error: 'Os dados da venda foram alterados desde a última preparação. Revise a NF-e novamente antes de reenviar.',
    });
    expect(JSON.stringify(r)).not.toContain(await hashDaPrevia(g, vendaId)); // o hash esperado não vaza
    await nadaMudou(g, vendaId, t1, antes, aud);

    // P. nova prévia (H2) e nova confirmação: segue
    const h2 = await hashDaPrevia(g, vendaId);
    expect(h2).not.toBe(h1);
    expect(await reenviarNfeAposErroServico(ctx(g), t1, 'revisado', h2!)).toMatchObject({ success: true, data: { novaTentativa: { tentativa: 2 } } });
  });

  it('F. quantidade do item alterada (totais coerentes) → recusa', async () => {
    const { g, vendaId, t1 } = await t1EmErro();
    const h1 = await hashDaPrevia(g, vendaId);
    const antes = await linha(t1);
    const aud = (await auditoriaDe(t1)).length;
    const [item] = await banco.db.select().from(vendaItens).where(and(eq(vendaItens.vendaId, vendaId), eq(vendaItens.ordem, 0)));
    await banco.db.update(vendaItens).set({ quantidade: '3.000', valorTotalItem: '1800.00' }).where(eq(vendaItens.id, item.id));
    await banco.db.update(vendas).set({ subtotal: '2080.00', valorTotal: '2080.00' }).where(eq(vendas.id, vendaId));
    expect(await hashDaPrevia(g, vendaId)).toMatch(/^[0-9a-f]{64}$/); // continua sem bloqueio: só o conteúdo mudou
    expect(await reenviarNfeAposErroServico(ctx(g), t1, 'x', h1!)).toMatchObject({ success: false, codigo: 'HASH_DIVERGENTE' });
    await nadaMudou(g, vendaId, t1, antes, aud);
  });

  it('H. preço/valor alterado → recusa', async () => {
    const { g, vendaId, t1 } = await t1EmErro();
    const h1 = await hashDaPrevia(g, vendaId);
    const antes = await linha(t1);
    const aud = (await auditoriaDe(t1)).length;
    const [item] = await banco.db.select().from(vendaItens).where(and(eq(vendaItens.vendaId, vendaId), eq(vendaItens.ordem, 1)));
    await banco.db.update(vendaItens).set({ precoUnitario: '150.00', valorTotalItem: '300.00' }).where(eq(vendaItens.id, item.id));
    await banco.db.update(vendas).set({ subtotal: '1500.00', valorTotal: '1500.00' }).where(eq(vendas.id, vendaId));
    expect(await reenviarNfeAposErroServico(ctx(g), t1, 'x', h1!)).toMatchObject({ success: false, codigo: 'HASH_DIVERGENTE' });
    await nadaMudou(g, vendaId, t1, antes, aud);
  });

  it('G. endereço fiscal do cliente alterado → recusa', async () => {
    const { g, vendaId, clienteId, t1 } = await t1EmErro();
    const h1 = await hashDaPrevia(g, vendaId);
    const antes = await linha(t1);
    const aud = (await auditoriaDe(t1)).length;
    const [c] = await banco.db.select({ endereco: clientes.endereco }).from(clientes).where(eq(clientes.id, clienteId));
    await banco.db.update(clientes).set({ endereco: 'AVENIDA ALTERADA' }).where(eq(clientes.id, clienteId));
    try {
      expect(await reenviarNfeAposErroServico(ctx(g), t1, 'x', h1!)).toMatchObject({ success: false, codigo: 'HASH_DIVERGENTE' });
      await nadaMudou(g, vendaId, t1, antes, aud);
    } finally {
      await banco.db.update(clientes).set({ endereco: c.endereco }).where(eq(clientes.id, clienteId)); // cliente é compartilhado pelas fixtures
    }
  });

  it('C/D. hash ausente, vazio, fora do formato ou adulterado → recusa, sem revelar o esperado', async () => {
    const { g, vendaId, t1 } = await t1EmErro();
    const h1 = (await hashDaPrevia(g, vendaId))!;
    const antes = await linha(t1);
    const aud = (await auditoriaDe(t1)).length;
    for (const invalido of [undefined, null, '', '   ', 'abc', h1.toUpperCase(), `${h1}0`, h1.slice(0, 63), 'g'.repeat(64)]) {
      const r = await reenviarNfeAposErroServico(ctx(g), t1, 'x', invalido as unknown as string);
      expect(r).toMatchObject({ success: false, codigo: 'PARAMETRO_INVALIDO' });
      expect(JSON.stringify(r)).not.toContain(h1);
    }
    const adulterado = `${h1.slice(0, 63)}${h1.endsWith('0') ? '1' : '0'}`;
    const r = await reenviarNfeAposErroServico(ctx(g), t1, 'x', adulterado);
    expect(r).toMatchObject({ success: false, codigo: 'HASH_DIVERGENTE' });
    expect(JSON.stringify(r)).not.toContain(h1);
    await nadaMudou(g, vendaId, t1, antes, aud);
  });

  it('E. bloqueio fiscal novo tem prioridade sobre o hash → recusa, zero t2', async () => {
    const { g, vendaId, produto1, t1 } = await t1EmErro();
    const h1 = await hashDaPrevia(g, vendaId);
    const antes = await linha(t1);
    const aud = (await auditoriaDe(t1)).length;
    await banco.db.update(produtos).set({ cfop: null }).where(eq(produtos.id, produto1));
    const r = await reenviarNfeAposErroServico(ctx(g), t1, 'x', h1!);
    expect(r).toMatchObject({ success: false, codigo: 'BLOQUEIOS_FISCAIS', bloqueios: [expect.objectContaining({ codigo: 'ITEM_CFOP_AUSENTE' })] });
    await nadaMudou(g, vendaId, t1, antes, aud);
  });

  it('I. duas confirmações simultâneas com o mesmo hash válido → exatamente uma t2 e uma emissão', async () => {
    const { g, vendaId, t1 } = await t1EmErro();
    g.roteiro.atrasoEmitirMs = 100;
    const h1 = await hashDaPrevia(g, vendaId);
    const rs = await Promise.all([1, 2, 3].map(() => reenviarNfeAposErroServico(ctx(g), t1, 'clique duplo', h1!)));
    expect(rs.every((r) => r.success)).toBe(true);
    const todos = await docs(vendaId);
    expect(todos.map((d) => d.tentativa)).toEqual([1, 2]);
    expect(g.chamadas.emitir).toHaveLength(2); // t1 + uma única t2
  });

  it('J. duas conexões: venda alterada por outra transação que segurava a trava → comparação no estado já confirmado; zero t2', async () => {
    const { g, vendaId, produto1, t1 } = await t1EmErro();
    const h1 = await hashDaPrevia(g, vendaId);
    const antes = await linha(t1);
    const aud = (await auditoriaDe(t1)).length;
    const outra = postgres(banco.url, { max: 1, onnotice: () => {} });
    let reenvio!: Promise<Awaited<ReturnType<typeof reenviarNfeAposErroServico>>>;
    let terminou = false;
    try {
      await outra.begin(async (tx) => {
        await tx`select id from vendas where id = ${vendaId} for update`; // B trava a venda
        reenvio = reenviarNfeAposErroServico(ctx(g), t1, 'x', h1!).then((r) => { terminou = true; return r; });
        await esperar(400);
        expect(terminou).toBe(false); // A esperando a trava da venda (no banco, não em JavaScript)
        await tx`update produtos set ncm = '85176294' where id = ${produto1}`; // B muda um dado fiscal e confirma
      });
      const r = await reenvio;
      expect(r).toMatchObject({ success: false, codigo: 'HASH_DIVERGENTE' });
      await nadaMudou(g, vendaId, t1, antes, aud);

      // Mesmo cenário, mas B desiste (rollback): A segue com o estado que foi conferido
      const h2 = await hashDaPrevia(g, vendaId);
      await outra.begin(async (tx) => {
        await tx`select id from vendas where id = ${vendaId} for update`;
        reenvio = reenviarNfeAposErroServico(ctx(g), t1, 'x', h2!);
        await esperar(300);
        await tx`update produtos set ncm = '84713012' where id = ${produto1}`;
        throw new Error('rollback proposital');
      }).catch((e: Error) => { if (e.message !== 'rollback proposital') throw e; });
      expect(await reenvio).toMatchObject({ success: true, data: { novaTentativa: { tentativa: 2 } } });
      const [, d2] = await docs(vendaId);
      expect(d2.payloadHash).toBe(h2);
    } finally {
      await outra.end({ timeout: 5 });
    }
  });

  describe('K/L/M. a situação real da tentativa anterior na Notaas continua prevalecendo', () => {
    /** t1 aceita pela Notaas (com invoiceId) e depois rejeitada pela SEFAZ (error). */
    async function t1ErroComInvoice() {
      const g = criarGatewayMock({ status: respostas.status('error') });
      const { vendaId } = await criarVenda(banco.db);
      const prep = await prepararNfeServico(ctx(g), vendaId);
      const r = await emitirNfeHomologacaoServico(ctx(g), vendaId, prep.success ? prep.data.payloadHash! : '');
      const t1 = r.success ? r.data.documento.id : '';
      await consultarStatusNfeServico(ctx(g), t1);
      expect((await linha(t1)).status).toBe('error');
      return { g, vendaId, t1, h1: (await hashDaPrevia(g, vendaId))! };
    }

    it('K. anterior agora issued → nenhuma t2 (mesmo com hash válido)', async () => {
      const { g, vendaId, t1, h1 } = await t1ErroComInvoice();
      g.roteiro.status = respostas.status('issued');
      expect(await reenviarNfeAposErroServico(ctx(g), t1, 'x', h1)).toMatchObject({ success: true, data: { resultado: 'ANTERIOR_AUTORIZADA', novaTentativa: null } });
      expect(await docs(vendaId)).toHaveLength(1);
      expect(g.chamadas.emitir).toHaveLength(1);
    });

    it('L. anterior ainda processing → nenhuma t2', async () => {
      const { g, vendaId, t1, h1 } = await t1ErroComInvoice();
      g.roteiro.status = respostas.status('processing');
      expect(await reenviarNfeAposErroServico(ctx(g), t1, 'x', h1)).toMatchObject({ success: false, codigo: 'PROVEDOR_AINDA_PROCESSANDO' });
      expect(await docs(vendaId)).toHaveLength(1);
    });

    it('M. falha ao consultar a anterior → nenhuma t2', async () => {
      const { g, vendaId, t1, h1 } = await t1ErroComInvoice();
      g.roteiro.status = respostas.statusFalha();
      expect(await reenviarNfeAposErroServico(ctx(g), t1, 'x', h1)).toMatchObject({ success: false, codigo: 'CONFERENCIA_EXTERNA_FALHOU' });
      expect(await docs(vendaId)).toHaveLength(1);
      expect(g.chamadas.emitir).toHaveLength(1);
    });

    it('dados alterados: recusa ANTES de consultar a Notaas e sem tocar em t1', async () => {
      const { g, vendaId, t1 } = await t1ErroComInvoice();
      const antes = await linha(t1);
      const consultas = g.chamadas.status.length;
      const [item] = await banco.db.select().from(vendaItens).where(and(eq(vendaItens.vendaId, vendaId), eq(vendaItens.ordem, 1)));
      const prod = item.produtoId!;
      await banco.db.update(produtos).set({ ncm: '94032000' }).where(eq(produtos.id, prod));
      const velho = 'e'.repeat(64);
      expect(await reenviarNfeAposErroServico(ctx(g), t1, 'x', velho)).toMatchObject({ success: false, codigo: 'HASH_DIVERGENTE' });
      expect(g.chamadas.status).toHaveLength(consultas);
      expect(await linha(t1)).toEqual(antes);
    });
  });

  it('retomada de t2 criada e não enviada só acontece com o hash dela', async () => {
    const { g, vendaId, t1 } = await t1EmErro();
    const h1 = await hashDaPrevia(g, vendaId);
    // simula um pedido que criou t2 e caiu antes de enviar
    const [a] = await docs(vendaId);
    const [t2] = await banco.db.insert(nfeDocumentos).values({
      origemTipo: 'venda', origemId: vendaId, tentativa: 2, documentoAnteriorId: a.id, status: 'submitting', ambiente: 'homologacao',
      snapshot: a.snapshot, payloadEnvio: a.payloadEnvio, payloadHash: 'd'.repeat(64),
    }).returning();
    expect(await reenviarNfeAposErroServico(ctx(g), t1, 'x', h1!)).toMatchObject({ success: false, codigo: 'HASH_DIVERGENTE' });
    expect((await linha(t2.id)).envioIniciadoEm).toBeNull();
    expect(g.chamadas.emitir).toHaveLength(1);
  });
});
