// @vitest-environment node
//
// Fluxo transacional da E3 contra um PostgreSQL DESCARTÁVEL com a estrutura
// real (migrations 0000→0012). Pulado sem NFE_TEST_DATABASE_URL — ver
// tests/helpers/banco-descartavel.ts. Nenhuma chamada sai para a rede: o
// gateway é o de mentira (nfe-gateway-mock.ts).
//
// Dados fiscais das fixtures são ARTIFICIAIS, só para teste estrutural.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { and, eq, sql as dsql } from 'drizzle-orm';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import * as schema from '@/db/schema';
import { nfeDocumentos, fiscalConfiguracoes } from '@/db/schema/fiscal';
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
import { criarGatewayMock, respostas, type GatewayMock } from '@/lib/fiscal/nfe-gateway-mock';
import { gatewayDesativado } from '@/lib/fiscal/nfe-gateway';
import type { RegrasOperacaoNfe } from '@/lib/fiscal/nfe-payload';
import { criarBancoDescartavel, temBancoDescartavel, type BancoDescartavel } from '../helpers/banco-descartavel';
import { ATOR_TESTE, REGRAS_TESTE, criarVenda as criarVendaFixture, seedFiscal, hashAtualDoDocumento } from '../helpers/fixture-venda';

const REGRAS: RegrasOperacaoNfe = REGRAS_TESTE;
const ATOR = ATOR_TESTE;

describe.skipIf(!temBancoDescartavel)('E3 — fluxo transacional da NF-e (Postgres descartável)', { timeout: 30_000 }, () => {
  let banco: BancoDescartavel;
  const ctx = (gateway: GatewayMock | typeof gatewayDesativado, regras = REGRAS, db = banco.db): ContextoNfe =>
    ({ db, gateway, ator: ATOR, regras, emissaoAutorizada: true });

  beforeAll(async () => {
    banco = await criarBancoDescartavel();
    await seedFiscal(banco.db, banco.sql);
  }, 120_000);

  afterAll(async () => { await banco?.encerrar(); }, 60_000);

  const criarVenda = (opcoes?: Parameters<typeof criarVendaFixture>[1]) => criarVendaFixture(banco.db, opcoes);

  async function hashPreparado(vendaId: string, gateway: GatewayMock) {
    const r = await prepararNfeServico(ctx(gateway), vendaId);
    if (!r.success) throw new Error(r.error);
    expect(r.data.bloqueios).toEqual([]);
    return r.data.payloadHash!;
  }

  const docs = (vendaId: string) =>
    banco.db.select().from(nfeDocumentos).where(eq(nfeDocumentos.origemId, vendaId)).orderBy(nfeDocumentos.tentativa);

  async function emitido(gateway: GatewayMock) {
    const { vendaId, ...resto } = await criarVenda();
    const hash = await hashPreparado(vendaId, gateway);
    const r = await emitirNfeHomologacaoServico(ctx(gateway), vendaId, hash);
    if (!r.success) throw new Error(r.error);
    return { vendaId, hash, doc: r.data.documento, ...resto };
  }

  // ── Preparação ─────────────────────────────────────────────────────────────
  describe('preparação', () => {
    it('1. venda inexistente / id inválido', async () => {
      const g = criarGatewayMock();
      expect(await prepararNfeServico(ctx(g), '00000000-0000-4000-8000-000000000000')).toMatchObject({ success: false, codigo: 'VENDA_NAO_ENCONTRADA' });
      expect(await prepararNfeServico(ctx(g), 'nao-e-uuid')).toMatchObject({ success: false, codigo: 'PARAMETRO_INVALIDO' });
    });

    it('2. venda cancelada vem com bloqueio', async () => {
      const { vendaId } = await criarVenda();
      await banco.db.update(vendas).set({ status: 'CANCELADA' }).where(eq(vendas.id, vendaId));
      const r = await prepararNfeServico(ctx(criarGatewayMock()), vendaId);
      expect(r.success && r.data.bloqueios.map((b) => b.codigo)).toContain('VENDA_STATUS');
      expect(r.success && r.data.payload).toBeNull();
    });

    it('3. bloqueio fiscal (produto sem CFOP)', async () => {
      const { vendaId } = await criarVenda({ cfop: null });
      const r = await prepararNfeServico(ctx(criarGatewayMock()), vendaId);
      expect(r.success && r.data.bloqueios.map((b) => b.codigo)).toContain('ITEM_CFOP_AUSENTE');
      expect(r.success && r.data.payloadHash).toBeNull();
    });

    it('4/5. preparação válida devolve resumo e NÃO grava nada nem chama gateway', async () => {
      const { vendaId } = await criarVenda();
      const g = criarGatewayMock();
      const [{ n: docsAntes }] = await banco.db.select({ n: dsql<number>`count(*)::int` }).from(nfeDocumentos);
      const [{ n: auditAntes }] = await banco.db.select({ n: dsql<number>`count(*)::int` }).from(auditLogs);
      const r = await prepararNfeServico(ctx(g), vendaId);
      expect(r.success).toBe(true);
      if (!r.success) return;
      expect(r.data.bloqueios).toEqual([]);
      expect(r.data.payloadHash).toMatch(/^[0-9a-f]{64}$/);
      expect(r.data.venda).toMatchObject({ id: vendaId, status: 'APROVADA', valorTotal: '1480.00', quantidadeItens: 2 });
      expect(r.data.documentos).toEqual([]);
      const [{ n: docsDepois }] = await banco.db.select({ n: dsql<number>`count(*)::int` }).from(nfeDocumentos);
      const [{ n: auditDepois }] = await banco.db.select({ n: dsql<number>`count(*)::int` }).from(auditLogs);
      expect(docsDepois).toBe(docsAntes);
      expect(auditDepois).toBe(auditAntes);
      expect(g.chamadas.emitir).toHaveLength(0);
      expect(g.chamadas.status).toHaveLength(0);
    });

    it('sem finalidade da compra e sem regras a preparação bloqueia', async () => {
      const { vendaId } = await criarVenda({ finalidadeCompra: null });
      const r = await prepararNfeServico(ctx(criarGatewayMock(), {}), vendaId);
      expect(r.success && r.data.bloqueios.map((b) => b.codigo)).toEqual(expect.arrayContaining(['CONSUMIDOR_FINAL_INDEFINIDO', 'PRESENCA_INDEFINIDA']));
    });
  });

  // ── Hash ───────────────────────────────────────────────────────────────────
  describe('hash da preparação', () => {
    it('6. hash igual ao atual → emite', async () => {
      const g = criarGatewayMock();
      const { vendaId } = await criarVenda();
      const hash = await hashPreparado(vendaId, g);
      const r = await emitirNfeHomologacaoServico(ctx(g), vendaId, hash);
      expect(r).toMatchObject({ success: true, data: { resultado: 'ENVIADO' } });
    });

    it('7. venda alterada depois da preparação → recusa, nada criado', async () => {
      const g = criarGatewayMock();
      const { vendaId } = await criarVenda();
      const hash = await hashPreparado(vendaId, g);
      await banco.db.update(vendaItens).set({ precoUnitario: '610.00', valorTotalItem: '1220.00' }).where(and(eq(vendaItens.vendaId, vendaId), eq(vendaItens.ordem, 0)));
      await banco.db.update(vendas).set({ subtotal: '1500.00', valorTotal: '1500.00' }).where(eq(vendas.id, vendaId));
      const r = await emitirNfeHomologacaoServico(ctx(g), vendaId, hash);
      expect(r).toMatchObject({ success: false, codigo: 'HASH_DIVERGENTE' });
      expect(await docs(vendaId)).toHaveLength(0);
      expect(g.chamadas.emitir).toHaveLength(0);
    });

    it('hash com formato inválido → recusa', async () => {
      const { vendaId } = await criarVenda();
      expect(await emitirNfeHomologacaoServico(ctx(criarGatewayMock()), vendaId, 'abc')).toMatchObject({ success: false, codigo: 'PARAMETRO_INVALIDO' });
    });

    it('venda com bloqueio fiscal → recusa com os bloqueios', async () => {
      const { vendaId } = await criarVenda({ cfop: null });
      const r = await emitirNfeHomologacaoServico(ctx(criarGatewayMock()), vendaId, 'a'.repeat(64));
      expect(r).toMatchObject({ success: false, codigo: 'BLOQUEIOS_FISCAIS' });
      expect(!r.success && r.bloqueios?.map((b) => b.codigo)).toContain('ITEM_CFOP_AUSENTE');
    });
  });

  // ── Idempotência ───────────────────────────────────────────────────────────
  describe('idempotência', () => {
    it('8. primeira emissão cria um documento completo (t1) e chama o gateway uma vez', async () => {
      const g = criarGatewayMock();
      const { vendaId, hash } = await emitido(g);
      const [d] = await docs(vendaId);
      expect(d).toMatchObject({
        origemTipo: 'venda', origemId: vendaId, tentativa: 1, documentoAnteriorId: null,
        chaveIdempotencia: `venda:${vendaId}:t1`, ambiente: 'homologacao', status: 'queued',
        payloadHash: hash, solicitadoPor: 'user-teste', destinatarioDocumento: '11222333000181',
        destinatarioUf: 'MG', valorTotal: '1480.00', envioIncerto: false,
      });
      expect(d.invoiceId).toMatch(/^mock-invoice-/);
      expect(d.envioIniciadoEm).not.toBeNull();
      expect(d.snapshot).toMatchObject({ versao: 1, origem: { id: vendaId } });
      expect(d.payloadEnvio).toMatchObject({ modelo: 55, pagamentos: [{ tipoPagamento: '15', valor: 1480 }] });
      expect(g.chamadas.emitir).toEqual([d.id]);
    });

    it('9/11. segundo clique não cria outro documento nem chama o gateway de novo', async () => {
      const g = criarGatewayMock();
      const { vendaId, hash, doc } = await emitido(g);
      const r = await emitirNfeHomologacaoServico(ctx(g), vendaId, hash);
      expect(r).toMatchObject({ success: true, data: { resultado: 'JA_EXISTIA', documento: { id: doc.id } } });
      expect(await docs(vendaId)).toHaveLength(1);
      expect(g.chamadas.emitir).toHaveLength(1);
    });

    it('10. N chamadas simultâneas (duas "instâncias", pools separados) → exatamente UM documento e UM envio', async () => {
      const g = criarGatewayMock({ atrasoEmitirMs: 150 });
      const { vendaId } = await criarVenda();
      const hash = await hashPreparado(vendaId, g);
      // Segunda "instância do servidor": outro pool de conexões ao mesmo banco.
      const sql2 = postgres(banco.url, { max: 10, onnotice: () => {} });
      const db2 = drizzle(sql2, { schema });
      try {
        const N = 16;
        const resultados = await Promise.all(
          Array.from({ length: N }, (_, i) => emitirNfeHomologacaoServico(ctx(g, REGRAS, i % 2 ? db2 : banco.db), vendaId, hash)),
        );
        expect(resultados.every((r) => r.success)).toBe(true);
        const enviados = resultados.filter((r) => r.success && r.data.resultado === 'ENVIADO');
        expect(enviados).toHaveLength(1);
        const ids = new Set(resultados.map((r) => (r.success ? r.data.documento.id : null)));
        expect(ids.size).toBe(1);
        expect(await docs(vendaId)).toHaveLength(1);
        expect(g.chamadas.emitir).toHaveLength(1);
      } finally {
        await sql2.end({ timeout: 5 });
      }
    });

    it('11. documento ativo existente impede outra NF-e mesmo com nova preparação', async () => {
      const g = criarGatewayMock();
      const { vendaId } = await emitido(g);
      const r = await prepararNfeServico(ctx(g), vendaId);
      expect(r.success && r.data.documentos).toHaveLength(1);
      const r2 = await emitirNfeHomologacaoServico(ctx(g), vendaId, r.success ? r.data.payloadHash! : '');
      expect(r2).toMatchObject({ success: true, data: { resultado: 'JA_EXISTIA' } });
      expect(await docs(vendaId)).toHaveLength(1);
    });

    it('12. NF-e issued impede nova emissão e reenvio', async () => {
      const g = criarGatewayMock({ status: respostas.status('issued') });
      const { vendaId, hash, doc } = await emitido(g);
      await consultarStatusNfeServico(ctx(g), doc.id);
      expect(await emitirNfeHomologacaoServico(ctx(g), vendaId, hash)).toMatchObject({ success: true, data: { resultado: 'JA_EXISTIA', documento: { status: 'issued' } } });
      expect(await reenviarNfeAposErroServico(ctx(g), doc.id, 'tentar de novo', await hashAtualDoDocumento(banco.db, doc.id))).toMatchObject({ success: false, codigo: 'ESTADO_NAO_PERMITE' });
      expect(await docs(vendaId)).toHaveLength(1);
      expect(g.chamadas.emitir).toHaveLength(1);
    });

    it('venda com tentativa em error não emite de novo por aqui (só reenvio explícito)', async () => {
      const g = criarGatewayMock({ emitir: respostas.rejeitada() });
      const { vendaId, hash } = await emitido(g);
      expect(await emitirNfeHomologacaoServico(ctx(g), vendaId, hash)).toMatchObject({ success: false, codigo: 'TENTATIVA_ANTERIOR_EXISTE' });
      expect(await docs(vendaId)).toHaveLength(1);
    });

    it('gateway desativado (situação real das actions na E3) → nada é criado', async () => {
      const { vendaId } = await criarVenda();
      const hash = await hashPreparado(vendaId, criarGatewayMock());
      expect(await emitirNfeHomologacaoServico(ctx(gatewayDesativado), vendaId, hash)).toMatchObject({ success: false, codigo: 'INTEGRACAO_DESATIVADA' });
      expect(await docs(vendaId)).toHaveLength(0);
    });
  });

  // ── Estados ────────────────────────────────────────────────────────────────
  describe('estados', () => {
    it('13/30. timeout → fica submitting com envio_incerto; novo clique não reenvia', async () => {
      const g = criarGatewayMock({ emitir: respostas.timeout() });
      const { vendaId, hash, doc } = await emitido(g);
      expect(doc).toMatchObject({ status: 'submitting', envioIncerto: true, envioIniciado: true, invoiceId: null });
      const r = await emitirNfeHomologacaoServico(ctx(g), vendaId, hash);
      expect(r).toMatchObject({ success: true, data: { resultado: 'JA_EXISTIA' } });
      expect(g.chamadas.emitir).toHaveLength(1);
      expect(await reenviarNfeAposErroServico(ctx(g), doc.id, 'timeout', await hashAtualDoDocumento(banco.db, doc.id))).toMatchObject({ success: false, codigo: 'ESTADO_NAO_PERMITE' });
      const st = await consultarStatusNfeServico(ctx(g), doc.id);
      expect(st.success && st.data.avisos.map((a) => a.codigo)).toContain('ENVIO_INCERTO');
      expect(g.chamadas.status).toHaveLength(0);
    });

    it('14/28. sucesso → queued com invoiceId', async () => {
      const { doc } = await emitido(criarGatewayMock());
      expect(doc).toMatchObject({ status: 'queued', envioIncerto: false });
      expect(doc.invoiceId).toBeTruthy();
    });

    it('15/16. queued → processing → issued, com número, chave, protocolo e data', async () => {
      const g = criarGatewayMock({ status: respostas.status('processing') });
      const { doc } = await emitido(g);
      const p = await consultarStatusNfeServico(ctx(g), doc.id);
      expect(p).toMatchObject({ success: true, data: { alterado: true, documento: { status: 'processing' } } });
      g.roteiro.status = respostas.status('issued');
      const i = await consultarStatusNfeServico(ctx(g), doc.id);
      expect(i).toMatchObject({
        success: true,
        data: { alterado: true, documento: { status: 'issued', numero: 42, serie: 1, protocolo: '131260000000001', codigoStatus: 100 } },
      });
      const [d] = await banco.db.select().from(nfeDocumentos).where(eq(nfeDocumentos.id, doc.id));
      expect(d.chaveAcesso).toMatch(/^\d{44}$/);
      expect(d.emitidaEm?.toISOString()).toBe('2026-09-27T12:01:00.000Z');
      expect(d.statusConsultadoEm).not.toBeNull();
    });

    it('17/29. erro definitivo: na emissão (400) e no status (rejeição SEFAZ)', async () => {
      const rej = await emitido(criarGatewayMock({ emitir: respostas.rejeitada() }));
      expect(rej.doc).toMatchObject({ status: 'error', invoiceId: null, envioIncerto: false });
      const [d] = await docs(rej.vendaId);
      expect(d.erroDetalhes).toMatchObject({ origem: 'envio', tipo: 'rejeitada', httpStatus: 400, codigo: 'PAYLOAD_INVALID' });

      const g = criarGatewayMock({ status: respostas.status('error') });
      const { doc } = await emitido(g);
      const r = await consultarStatusNfeServico(ctx(g), doc.id);
      expect(r).toMatchObject({ success: true, data: { documento: { status: 'error', codigoStatus: 225 } } });
    });

    it('18. issued não regride (processing/error externos são ignorados)', async () => {
      const g = criarGatewayMock({ status: respostas.status('issued') });
      const { doc } = await emitido(g);
      await consultarStatusNfeServico(ctx(g), doc.id);
      for (const s of ['processing', 'error', 'queued'] as const) {
        g.roteiro.status = respostas.status(s);
        const r = await consultarStatusNfeServico(ctx(g), doc.id);
        expect(r).toMatchObject({ success: true, data: { alterado: false, documento: { status: 'issued' } } });
        expect(r.success && r.data.avisos.map((a) => a.codigo)).toContain('REGRESSAO_IGNORADA');
      }
    });

    it('chave de acesso repetida em outra nota NÃO é mascarada como conflito de tentativa', async () => {
      const mesmaChave = respostas.status('issued');
      const g = criarGatewayMock({ status: mesmaChave });
      const a = await emitido(g);
      const b = await emitido(g);
      await consultarStatusNfeServico(ctx(g), a.doc.id);
      // E4.2: a chave já de outro documento é recusada antes de gravar (antes
      // era a exceção do índice único); continua sem virar "conflito de tentativa".
      expect(await consultarStatusNfeServico(ctx(g), b.doc.id)).toMatchObject({ success: false, codigo: 'DADOS_EXTERNOS_CONFLITANTES' });
      const [db] = await docs(b.vendaId);
      expect(db.status).toBe('queued');
      expect(db.chaveAcesso).toBeNull();
    });

    it('resposta inesperada do gateway vira envio incerto, nunca sucesso', async () => {
      const g = criarGatewayMock({ emitir: { ok: true, qualquer: 'coisa' } });
      const { doc } = await emitido(g);
      expect(doc).toMatchObject({ status: 'submitting', envioIncerto: true });
      const g2 = criarGatewayMock({ emitir: () => { throw new Error('rede caiu'); } });
      const { doc: d2 } = await emitido(g2);
      expect(d2).toMatchObject({ status: 'submitting', envioIncerto: true });
    });

    it('tpAmb = 1 (produção) na resposta gera alerta', async () => {
      const g = criarGatewayMock({ emitir: respostas.aceita('queued', 1) });
      const { vendaId } = await criarVenda();
      const hash = await hashPreparado(vendaId, g);
      const r = await emitirNfeHomologacaoServico(ctx(g), vendaId, hash);
      expect(r.success && r.data.avisos.map((a) => a.codigo)).toContain('ALERTA_AMBIENTE_PRODUCAO');
      const [d] = await docs(vendaId);
      expect(d.tpAmb).toBe(1);
    });

    it('6D.10 — tpAmb ausente: "não informado", sem alerta; a consulta de status grava tp_amb 2', async () => {
      const aceitaSemTpAmb = { ...respostas.aceita('queued'), tpAmb: null };
      const g = criarGatewayMock({ emitir: aceitaSemTpAmb, status: respostas.status('issued') });
      const { vendaId } = await criarVenda();
      const hash = await hashPreparado(vendaId, g);
      const r = await emitirNfeHomologacaoServico(ctx(g), vendaId, hash);
      const codigos = r.success ? r.data.avisos.map((a) => a.codigo) : [];
      expect(codigos).toContain('AMBIENTE_NAO_INFORMADO');
      expect(codigos).not.toContain('ALERTA_AMBIENTE_PRODUCAO');
      let [d] = await docs(vendaId);
      expect(d.tpAmb).toBeNull();
      expect(d.retornoApi).toMatchObject({ tpAmb: null, alertaAmbiente: false });
      const ev = await banco.sql<{ e: string }[]>`select dados_novos->>'evento' e from audit_logs where registro_id = ${d.id} order by created_at`;
      expect(ev.map((x) => x.e)).not.toContain('NFE_ALERTA_AMBIENTE_PRODUCAO');

      await consultarStatusNfeServico(ctx(g), d.id);
      [d] = await docs(vendaId);
      expect(d).toMatchObject({ status: 'issued', tpAmb: 2 });
    });
  });

  // ── Reenvio ────────────────────────────────────────────────────────────────
  describe('reenvio após erro', () => {
    it('19/23/24. error → t2 aponta para t1, e t1 fica intacta', async () => {
      const g = criarGatewayMock({ emitir: (n) => (n === 1 ? respostas.rejeitada() : respostas.aceita()) });
      const { vendaId, doc } = await emitido(g);
      const [t1Antes] = await docs(vendaId);
      const r = await reenviarNfeAposErroServico(ctx(g), doc.id, '  corrigido o cadastro  ', await hashAtualDoDocumento(banco.db, doc.id));
      expect(r).toMatchObject({ success: true, data: { resultado: 'NOVA_TENTATIVA', novaTentativa: { tentativa: 2, documentoAnteriorId: doc.id, status: 'queued' } } });
      const [t1, t2] = await docs(vendaId);
      expect(t2.chaveIdempotencia).toBe(`venda:${vendaId}:t2`);
      expect(t1).toEqual({ ...t1Antes, statusConsultadoEm: t1.statusConsultadoEm, updatedAt: t1.updatedAt });
      expect(t1.status).toBe('error');
      expect(g.chamadas.emitir).toEqual([t1.id, t2.id]);
      const [aud] = await banco.db.select().from(auditLogs).where(eq(auditLogs.registroId, t2.id)).orderBy(auditLogs.createdAt).limit(1);
      expect(aud).toMatchObject({ acao: 'INSERT', dadosNovos: { evento: 'NFE_NOVA_TENTATIVA', motivo: 'corrigido o cadastro', tentativa: 2 } });
    });

    it('20/21. issued e processing não reenviam', async () => {
      const gI = criarGatewayMock({ status: respostas.status('issued') });
      const i = await emitido(gI);
      await consultarStatusNfeServico(ctx(gI), i.doc.id);
      expect(await reenviarNfeAposErroServico(ctx(gI), i.doc.id, 'x', await hashAtualDoDocumento(banco.db, i.doc.id))).toMatchObject({ success: false, codigo: 'ESTADO_NAO_PERMITE', error: 'NF-e autorizada não pode ser reenviada.' });

      const gP = criarGatewayMock({ status: respostas.status('processing') });
      const p = await emitido(gP);
      await consultarStatusNfeServico(ctx(gP), p.doc.id);
      expect(await reenviarNfeAposErroServico(ctx(gP), p.doc.id, 'x', await hashAtualDoDocumento(banco.db, p.doc.id))).toMatchObject({ success: false, codigo: 'ESTADO_NAO_PERMITE' });

      const q = await emitido(criarGatewayMock());
      expect(await reenviarNfeAposErroServico(ctx(criarGatewayMock()), q.doc.id, 'x', await hashAtualDoDocumento(banco.db, q.doc.id))).toMatchObject({ success: false, codigo: 'ESTADO_NAO_PERMITE' });
    });

    it('22. motivo vazio ou só espaços é recusado', async () => {
      const { doc } = await emitido(criarGatewayMock({ emitir: respostas.rejeitada() }));
      for (const m of ['', '   ', '\n\t ']) {
        expect(await reenviarNfeAposErroServico(ctx(criarGatewayMock()), doc.id, m, await hashAtualDoDocumento(banco.db, doc.id))).toMatchObject({ success: false, codigo: 'MOTIVO_OBRIGATORIO' });
      }
    });

    it('25. nova tentativa usa o snapshot ATUAL; t1 guarda o antigo', async () => {
      const g = criarGatewayMock({ emitir: (n) => (n === 1 ? respostas.rejeitada() : respostas.aceita()) });
      const { vendaId, clienteId, doc } = await emitido(g);
      await banco.db.update(clientes).set({ numero: '200' }).where(eq(clientes.id, clienteId));
      await reenviarNfeAposErroServico(ctx(g), doc.id, 'endereço corrigido', await hashAtualDoDocumento(banco.db, doc.id));
      const [t1, t2] = await docs(vendaId);
      const numero = (d: typeof t1) => (d.snapshot as { destinatario: { endereco: { numero: string } } }).destinatario.endereco.numero;
      expect(numero(t1)).toBe('100');
      expect(numero(t2)).toBe('200');
      expect(t2.payloadHash).not.toBe(t1.payloadHash);
      await banco.db.update(clientes).set({ numero: '100' }).where(eq(clientes.id, clienteId));
    });

    it('26. nova preparação bloqueada → t2 não é criada', async () => {
      const g = criarGatewayMock({ emitir: respostas.rejeitada() });
      const { vendaId, doc, produto1 } = await emitido(g);
      await banco.db.update(produtos).set({ cfop: null }).where(eq(produtos.id, produto1));
      const r = await reenviarNfeAposErroServico(ctx(g), doc.id, 'tentar de novo', await hashAtualDoDocumento(banco.db, doc.id));
      expect(r).toMatchObject({ success: false, codigo: 'BLOQUEIOS_FISCAIS' });
      expect(await docs(vendaId)).toHaveLength(1);
      expect(g.chamadas.emitir).toHaveLength(1);
    });

    it('31. anterior em error, mas a Notaas diz issued → atualiza t1 e NÃO cria t2', async () => {
      const g = criarGatewayMock({ status: respostas.status('error') });
      const { vendaId, doc } = await emitido(g);
      await consultarStatusNfeServico(ctx(g), doc.id); // t1 → error (com invoiceId)
      g.roteiro.status = respostas.status('issued'); // a Notaas reprocessou e autorizou
      const r = await reenviarNfeAposErroServico(ctx(g), doc.id, 'reenviar', await hashAtualDoDocumento(banco.db, doc.id));
      expect(r).toMatchObject({ success: true, data: { resultado: 'ANTERIOR_AUTORIZADA', novaTentativa: null, anterior: { status: 'issued' } } });
      expect(await docs(vendaId)).toHaveLength(1);
      expect(g.chamadas.emitir).toHaveLength(1);
    });

    it('anterior em error mas a Notaas ainda processa, ou não responde → sem t2', async () => {
      const g = criarGatewayMock({ status: respostas.status('error') });
      const { vendaId, doc } = await emitido(g);
      await consultarStatusNfeServico(ctx(g), doc.id);
      g.roteiro.status = respostas.status('processing');
      expect(await reenviarNfeAposErroServico(ctx(g), doc.id, 'x', await hashAtualDoDocumento(banco.db, doc.id))).toMatchObject({ success: false, codigo: 'PROVEDOR_AINDA_PROCESSANDO' });
      g.roteiro.status = respostas.statusFalha();
      expect(await reenviarNfeAposErroServico(ctx(g), doc.id, 'x', await hashAtualDoDocumento(banco.db, doc.id))).toMatchObject({ success: false, codigo: 'CONFERENCIA_EXTERNA_FALHOU' });
      expect(await docs(vendaId)).toHaveLength(1);
    });

    it('reenvios simultâneos da mesma tentativa → exatamente uma t2', async () => {
      const g = criarGatewayMock({ emitir: (n) => (n === 1 ? respostas.rejeitada() : respostas.aceita()), atrasoEmitirMs: 50 });
      const { vendaId, doc } = await emitido(g);
      const h = await hashAtualDoDocumento(banco.db, doc.id);
      const rs = await Promise.all(Array.from({ length: 8 }, () => reenviarNfeAposErroServico(ctx(g), doc.id, 'corrida', h)));
      expect(rs.every((r) => r.success)).toBe(true);
      expect(await docs(vendaId)).toHaveLength(2);
      expect(g.chamadas.emitir).toHaveLength(2); // t1 + uma única t2
    });

    it('t1 error → t2 error → t3 issued', async () => {
      const g = criarGatewayMock({ emitir: (n) => (n < 3 ? respostas.rejeitada() : respostas.aceita()), status: respostas.status('issued') });
      const { vendaId, doc } = await emitido(g);
      const r2 = await reenviarNfeAposErroServico(ctx(g), doc.id, 'segunda', await hashAtualDoDocumento(banco.db, doc.id));
      const t2 = r2.success ? r2.data.novaTentativa! : null;
      const r3 = await reenviarNfeAposErroServico(ctx(g), t2!.id, 'terceira', await hashAtualDoDocumento(banco.db, t2!.id));
      const t3 = r3.success ? r3.data.novaTentativa! : null;
      await consultarStatusNfeServico(ctx(g), t3!.id);
      const todos = await docs(vendaId);
      expect(todos.map((d) => `${d.tentativa}:${d.status}`)).toEqual(['1:error', '2:error', '3:issued']);
      expect(todos[2].documentoAnteriorId).toBe(todos[1].id);
      expect(todos[1].documentoAnteriorId).toBe(todos[0].id);
    });
  });

  // ── Venda, auditoria e ambiente ────────────────────────────────────────────
  describe('efeitos na venda e auditoria', () => {
    it('NF-e autorizada em homologação NÃO muda a venda, estoque nem financeiro', async () => {
      const g = criarGatewayMock({ status: respostas.status('issued') });
      const { vendaId, doc, produto1 } = await emitido(g);
      const [{ n: crAntes }] = await banco.db.select({ n: dsql<number>`count(*)::int` }).from(schema.contasReceber);
      await consultarStatusNfeServico(ctx(g), doc.id);
      const [v] = await banco.db.select().from(vendas).where(eq(vendas.id, vendaId));
      const [p] = await banco.db.select().from(produtos).where(eq(produtos.id, produto1));
      const [{ n: crDepois }] = await banco.db.select({ n: dsql<number>`count(*)::int` }).from(schema.contasReceber);
      expect(v.status).toBe('APROVADA');
      expect(v.dataFaturamento).toBeNull();
      expect(p.estoqueAtual).toBe('10.000');
      expect(crDepois).toBe(crAntes);
    });

    it('auditoria: eventos certos, acao aceita pelo CHECK, sem payload/snapshot/documento do cliente', async () => {
      const g = criarGatewayMock({ status: respostas.status('issued') });
      const { doc } = await emitido(g);
      await consultarStatusNfeServico(ctx(g), doc.id);
      const linhas = await banco.db.select().from(auditLogs).where(eq(auditLogs.registroId, doc.id)).orderBy(auditLogs.createdAt);
      expect(linhas.map((l) => [l.acao, (l.dadosNovos as { evento: string }).evento])).toEqual([
        ['INSERT', 'NFE_EMISSAO_INICIADA'],
        ['UPDATE', 'NFE_ENVIO_ACEITO'],
        ['UPDATE', 'NFE_STATUS_ATUALIZADO'],
      ]);
      const json = JSON.stringify(linhas);
      for (const proibido of ['payload_envio', 'snapshot', '"items"', '11222333000181', 'NOTEBOOK', 'ntaas_']) expect(json).not.toContain(proibido);
    });

    it('27. ambiente ≠ homologação → emissão recusada (mesmo sem a trava do banco)', async () => {
      const { vendaId } = await criarVenda();
      const hash = await hashPreparado(vendaId, criarGatewayMock());
      // Simula um futuro em que a trava da config foi removida: a aplicação ainda recusa.
      await banco.sql`ALTER TABLE fiscal_configuracoes DROP CONSTRAINT fiscal_configuracoes_trava_homologacao`;
      await banco.db.update(fiscalConfiguracoes).set({ ambiente: 'producao' });
      try {
        const r = await emitirNfeHomologacaoServico(ctx(criarGatewayMock()), vendaId, hash);
        expect(r).toMatchObject({ success: false, codigo: 'BLOQUEIOS_FISCAIS' });
        expect(!r.success && r.bloqueios?.map((b) => b.codigo)).toContain('AMBIENTE_BLOQUEADO');
        expect(await docs(vendaId)).toHaveLength(0);
        // e a trava de nfe_documentos (0011) continua recusando produção no banco
        await expect(banco.sql`insert into nfe_documentos (origem_tipo, origem_id, ambiente) values ('venda', ${vendaId}, 'producao')`).rejects.toThrow(/trava_homologacao/);
      } finally {
        await banco.db.update(fiscalConfiguracoes).set({ ambiente: 'homologacao' });
        await banco.sql`ALTER TABLE fiscal_configuracoes ADD CONSTRAINT fiscal_configuracoes_trava_homologacao CHECK (ambiente = 'homologacao')`;
      }
    });
  });
});
