// @vitest-environment node
//
// E4.2 — status, webhook e conciliação, ponta a ponta e 100% local:
//   serviço do Next → gateway edge → Edges REAIS no Deno (nfe-emitir,
//   nfe-status, nfe-webhook, nfe-conciliar) → mock da Notaas em 127.0.0.1 →
//   Postgres descartável. Webhooks entram assinados (HMAC) direto na Edge.
//
// Exige NFE_TEST_DATABASE_URL (Postgres local) e NFE_DENO_BIN; sem eles, é
// pulado. A Edge sobe com --allow-net=127.0.0.1,localhost e o fetch do Node
// passa pela trava de rede local. Segredos são valores de teste gerados aqui.
//
// A ordem dos blocos importa: configuracao_validada é global (o primeiro
// bloco prova que ela só vira com autorização), e eventos órfãos de webhook
// (bloco de segurança, no fim) bloqueiam a conciliação "inexistente".

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomBytes } from 'node:crypto';
import { and, eq, isNull, sql as dsql } from 'drizzle-orm';
import * as schema from '@/db/schema';
import { nfeDocumentos, nfeEventos, fiscalConfiguracoes } from '@/db/schema/fiscal';
import { vendas } from '@/db/schema/vendas';
import { produtos } from '@/db/schema/produtos';
import { auditLogs } from '@/db/schema/audit-logs';
import {
  conciliarNfeServico,
  consultarStatusNfeServico,
  emitirNfeHomologacaoServico,
  prepararNfeServico,
  reenviarNfeAposErroServico,
  type ContextoNfe,
} from '@/lib/fiscal/nfe-servico';
import { criarGatewayEdge } from '@/lib/fiscal/nfe-gateway-edge';
import type { GatewayNfe } from '@/lib/fiscal/nfe-gateway';
import { criarBancoDescartavel, temBancoDescartavel, type BancoDescartavel } from '../helpers/banco-descartavel';
import { ATOR_TESTE, CNPJ_CLIENTE_TESTE, REGRAS_TESTE, criarVenda, seedFiscal, hashAtualDoDocumento } from '../helpers/fixture-venda';
import { iniciarNotaasMock, type CenarioStatus, type NotaasMock } from '../helpers/notaas-mock';
import { instalaBloqueioRedeExterna } from '../helpers/rede-local';
import { DENO, esperar, portaLivre, subirEdgeLocal, type EdgeLocal } from '../helpers/edge-local';
import { assinaWebhook, enviaWebhook } from '../helpers/webhook-notaas';

const habilitado = temBancoDescartavel && DENO !== '';
const SEGREDO = `teste-interno-${randomBytes(16).toString('hex')}`;
const API_KEY = `ntaas_teste_${randomBytes(12).toString('hex')}`;
const SEGREDO_WEBHOOK = `teste-webhook-${randomBytes(16).toString('hex')}`;

describe.skipIf(!habilitado)('E4.2 — status, webhook e conciliação (Edges reais + mock local)', { timeout: 90_000 }, () => {
  let banco: BancoDescartavel;
  let mock: NotaasMock;
  let edge: EdgeLocal;
  let desfazTrava: () => void;
  const extras: EdgeLocal[] = [];

  const ctx = (gateway: GatewayNfe): ContextoNfe => ({ db: banco.db, gateway, ator: ATOR_TESTE, regras: REGRAS_TESTE, emissaoAutorizada: true });
  const gatewayEdge = (url = edge.url) => criarGatewayEdge({ urlFuncoes: url, segredo: SEGREDO, timeoutMs: 15_000, timeoutConsultaMs: 15_000 });
  const subirOutraEdge = async (segredoWebhook: string | undefined = SEGREDO_WEBHOOK) => {
    const e = await subirEdgeLocal({ segredoInterno: SEGREDO, apiKey: API_KEY, notaasBaseUrl: mock.baseUrl, bancoUrl: banco.url, segredoWebhook });
    extras.push(e);
    return e;
  };

  const linha = async (id: string) => (await banco.db.select().from(nfeDocumentos).where(eq(nfeDocumentos.id, id)))[0];
  const eventosDe = async (id: string) =>
    (await banco.db.select().from(auditLogs).where(eq(auditLogs.registroId, id)).orderBy(auditLogs.createdAt))
      .map((a) => (a.dadosNovos as { evento: string }).evento);
  const quantos = (lista: string[], evento: string) => lista.filter((e) => e === evento).length;
  const config = async () => (await banco.db.select().from(fiscalConfiguracoes).where(eq(fiscalConfiguracoes.ativo, true)))[0];
  const eventosNotaas = (invoiceId: string) => banco.db.select().from(nfeEventos).where(eq(nfeEventos.invoiceId, invoiceId));

  async function chama(funcao: string, corpo: unknown) {
    const r = await fetch(`${edge.url}/${funcao}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-fiscal-secret': SEGREDO },
      body: JSON.stringify(corpo),
    });
    return { status: r.status, corpo: (await r.json()) as Record<string, unknown> };
  }
  const webhook = (entrega: unknown, url = edge.url) => enviaWebhook(url, entrega, { segredo: SEGREDO_WEBHOOK });

  /** Venda emitida pela Edge real: documento em queued com invoiceId. */
  async function emitido() {
    const { vendaId } = await criarVenda(banco.db);
    const g = gatewayEdge();
    const prep = await prepararNfeServico(ctx(g), vendaId);
    const hash = prep.success ? prep.data.payloadHash! : '';
    const r = await emitirNfeHomologacaoServico(ctx(g), vendaId, hash);
    if (!r.success) throw new Error(r.error);
    const d = await linha(r.data.documento.id);
    expect(d).toMatchObject({ status: 'queued', envioIncerto: false, envioProcessandoEm: null });
    return { id: d.id, invoiceId: d.invoiceId!, vendaId, hash };
  }

  /** Documento com a emissão num estado dado (via cenário do mock). */
  async function emitidoCom(cenario: '500' | '400' | 'timeout') {
    mock.cenario = cenario;
    const { vendaId } = await criarVenda(banco.db);
    const g = gatewayEdge();
    const prep = await prepararNfeServico(ctx(g), vendaId);
    const hash = prep.success ? prep.data.payloadHash! : '';
    const r = await emitirNfeHomologacaoServico(ctx(g), vendaId, hash);
    mock.cenario = '202';
    if (!r.success) throw new Error(r.error);
    return { id: r.data.documento.id, vendaId, hash };
  }

  const comoReplica = (f: (tx: typeof banco.sql) => Promise<unknown>) =>
    banco.sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await f(tx as unknown as typeof banco.sql);
    });

  beforeAll(async () => {
    desfazTrava = instalaBloqueioRedeExterna();
    banco = await criarBancoDescartavel();
    await seedFiscal(banco.db, banco.sql);
    mock = await iniciarNotaasMock();
    expect(new URL(mock.baseUrl).hostname).toBe('127.0.0.1');
    edge = await subirEdgeLocal({ segredoInterno: SEGREDO, apiKey: API_KEY, notaasBaseUrl: mock.baseUrl, bancoUrl: banco.url, segredoWebhook: SEGREDO_WEBHOOK });
  }, 120_000);

  afterAll(async () => {
    edge?.processo.kill();
    for (const e of extras) e.processo.kill();
    await mock?.encerrar();
    await banco?.encerrar();
    desfazTrava?.();
  }, 60_000);

  beforeEach(() => mock.reinicia('202'));

  // ── 8. configuracao_validada ──────────────────────────────────────────────
  describe('8/13. configuracao_validada só com autorização confirmada', () => {
    it('queued, processing, error, envio incerto, webhook inválido e tpAmb 1 NÃO validam', async () => {
      expect((await config()).configuracaoValidada).toBe(false);
      const a = await emitido();
      await consultarStatusNfeServico(ctx(gatewayEdge()), a.id); // queued
      mock.muda(a.invoiceId, 'processing');
      await consultarStatusNfeServico(ctx(gatewayEdge()), a.id);
      mock.rejeita(a.invoiceId);
      await consultarStatusNfeServico(ctx(gatewayEdge()), a.id);
      expect((await linha(a.id)).status).toBe('error');
      await emitidoCom('timeout');
      await emitidoCom('500');

      const b = await emitido();
      mock.autoriza(b.invoiceId);
      // assinatura errada: nada gravado
      expect((await enviaWebhook(edge.url, mock.entregaWebhook(b.invoiceId, 'nfe.issued'), { segredo: 'outro' })).status).toBe(401);
      expect((await linha(b.id)).status).toBe('queued');
      // webhook válido, mas a Notaas diz produção (tpAmb 1): aplica o fato, alerta e NÃO valida
      const entrega = mock.entregaWebhook(b.invoiceId, 'nfe.issued');
      (entrega.data as Record<string, unknown>).tpAmb = 1;
      expect(await webhook(entrega)).toMatchObject({ status: 200, corpo: { resultado: 'processado' } });
      expect((await linha(b.id)).status).toBe('issued');
      expect(edge.logs()).not.toContain(SEGREDO_WEBHOOK);

      const cfg = await config();
      expect(cfg.configuracaoValidada).toBe(false);
      expect(cfg.validadaEm).toBeNull();
      expect(mock.chamadas.filter((c) => c.caminho.endsWith('/emitir'))).toHaveLength(4);
    });

    it('23. status recupera a NF-e: issued com todos os campos, status_consultado_em, configuração validada, sem nova emissão', async () => {
      const { id, invoiceId } = await emitido();
      const nota = mock.autoriza(invoiceId);
      const emissoes = mock.chamadas.length;
      const r = await consultarStatusNfeServico(ctx(gatewayEdge()), id);
      expect(r).toMatchObject({ success: true, data: { alterado: false /* a Edge já aplicou */, documento: { status: 'issued', situacao: 'AUTORIZADA' } } });
      const d = await linha(id);
      expect(d).toMatchObject({
        status: 'issued', invoiceId, numero: nota.numero, serie: 1, chaveAcesso: nota.chaveAcesso, protocolo: nota.protocolo,
        codigoStatus: 100, motivo: 'Autorizado o uso da NF-e', envioIncerto: false, envioProcessandoEm: null,
      });
      expect(d.emitidaEm?.toISOString()).toBe('2026-09-28T15:01:02.000Z');
      expect(d.statusConsultadoEm).not.toBeNull();
      const cfg = await config();
      expect(cfg.configuracaoValidada).toBe(true);
      expect(cfg.validadaEm).not.toBeNull();
      expect(await eventosDe(id)).toEqual(['NFE_EMISSAO_INICIADA', 'NFE_ENVIO_ACEITO', 'NFE_STATUS_ATUALIZADO']);
      const [aud] = await banco.db.select().from(auditLogs).where(and(eq(auditLogs.tabela, 'fiscal_configuracoes')));
      expect(aud.dadosNovos).toMatchObject({ evento: 'NFE_CONFIGURACAO_VALIDADA', nfe_documento_id: id });
      expect(mock.chamadas).toHaveLength(emissoes);

      // segunda autorização: a configuração não "valida de novo"
      const outro = await emitido();
      mock.autoriza(outro.invoiceId);
      await consultarStatusNfeServico(ctx(gatewayEdge()), outro.id);
      expect(await banco.db.select().from(auditLogs).where(eq(auditLogs.tabela, 'fiscal_configuracoes'))).toHaveLength(1);
    });

    it('6D.7: auditoria da validação é objeto jsonb consultável por caminho (booleano segue booleano)', async () => {
      const [a] = await banco.sql<{ tn: string; ta: string; evento: string; doc: string; antes: string; depois: string }[]>`
        select jsonb_typeof(dados_novos) tn, jsonb_typeof(dados_antigos) ta, dados_novos->>'evento' evento,
               dados_novos->>'nfe_documento_id' doc, jsonb_typeof(dados_antigos->'configuracao_validada') antes,
               jsonb_typeof(dados_novos->'configuracao_validada') depois
          from audit_logs where tabela = 'fiscal_configuracoes'`;
      expect(a).toMatchObject({ tn: 'object', ta: 'object', evento: 'NFE_CONFIGURACAO_VALIDADA', antes: 'boolean', depois: 'boolean' });
      expect(a.doc).toMatch(/^[0-9a-f-]{36}$/);
    });
  });

  // ── 5/6/18. nfe-status ─────────────────────────────────────────────────────
  describe('Edge nfe-status', () => {
    it('só aceita { documentoId }; invoiceId do chamador é recusado sem consultar', async () => {
      const { id, invoiceId } = await emitido();
      expect(await chama('nfe-status', { documentoId: id, invoiceId })).toMatchObject({ status: 400 });
      expect(await chama('nfe-status', { documentoId: id, ambiente: 'producao' })).toMatchObject({ status: 400 });
      const semSegredo = await fetch(`${edge.url}/nfe-status`, { method: 'POST', body: JSON.stringify({ documentoId: id }) });
      expect(semSegredo.status).toBe(401);
      expect(mock.consultas).toHaveLength(0);
    });

    it('avança queued → processing com auditoria da Edge; consulta usa o invoiceId gravado', async () => {
      const { id, invoiceId } = await emitido();
      mock.muda(invoiceId, 'processing');
      const r = await chama('nfe-status', { documentoId: id });
      expect(r).toMatchObject({ status: 200, corpo: { tipo: 'ok', status: 'processing', aplicacao: { decisao: 'aplicar', statusFinal: 'processing', alterado: true } } });
      expect(mock.consultas).toEqual([invoiceId]);
      expect((await linha(id)).status).toBe('processing');
      const [ultima] = (await banco.db.select().from(auditLogs).where(eq(auditLogs.registroId, id)).orderBy(auditLogs.createdAt)).slice(-1);
      expect(ultima).toMatchObject({ acao: 'UPDATE', userName: 'Edge nfe-status' });
    });

    it('18. sem invoiceId: nunca chama a Notaas; devolve a situação derivada', async () => {
      const incerto = await emitidoCom('500');
      expect(await chama('nfe-status', { documentoId: incerto.id })).toMatchObject({ corpo: { tipo: 'sem_invoice', situacao: 'CONCILIACAO_NECESSARIA' } });
      const erro = await emitidoCom('400');
      expect(await chama('nfe-status', { documentoId: erro.id })).toMatchObject({ corpo: { tipo: 'sem_invoice', situacao: 'ERRO_CONFIRMADO' } });
      const n = await consultarStatusNfeServico(ctx(gatewayEdge()), incerto.id);
      expect(n.success && n.data.avisos.map((a) => a.codigo)).toEqual(['ENVIO_INCERTO', 'CONCILIACAO_NECESSARIA']);
      expect(mock.consultas).toHaveLength(0);
    });

    const falhas: CenarioStatus[] = ['401', '403', '404', '429', '500', '503', 'timeout', 'json_invalido', 'incompleto', 'outro_invoice'];
    for (const cenario of falhas) {
      it(`consulta com ${cenario}: documento intocado, nada emitido`, async () => {
        const { id, invoiceId } = await emitido();
        if (cenario === 'incompleto') mock.autoriza(invoiceId);
        const antes = await linha(id);
        const emissoes = mock.chamadas.length;
        mock.cenarioStatus = cenario;
        const r = await consultarStatusNfeServico(ctx(gatewayEdge()), id);
        expect(r).toMatchObject({ success: false, codigo: 'CONFERENCIA_EXTERNA_FALHOU' });
        expect(await linha(id)).toEqual(antes);
        expect(mock.consultas).toHaveLength(1); // sem retry automático
        expect(mock.chamadas).toHaveLength(emissoes);
        expect(edge.logs()).not.toContain(API_KEY); // o 401 do mock ecoa a chave
      });
    }

    it('10 consultas simultâneas: uma transição, uma auditoria', async () => {
      const { id, invoiceId } = await emitido();
      mock.autoriza(invoiceId);
      const rs = await Promise.all(Array.from({ length: 10 }, () => consultarStatusNfeServico(ctx(gatewayEdge()), id)));
      expect(rs.every((r) => r.success && r.data.documento.status === 'issued')).toBe(true);
      expect(quantos(await eventosDe(id), 'NFE_STATUS_ATUALIZADO')).toBe(1);
      expect(mock.consultas).toHaveLength(10);
    });

    it('13. envio_incerto com invoiceId conhecido: falha mantém; queued/issued resolvem pela Notaas', async () => {
      const { id, invoiceId } = await emitido();
      await banco.sql`update nfe_documentos set envio_incerto = true where id = ${id}`; // estado forçado
      mock.cenarioStatus = '503';
      expect(await consultarStatusNfeServico(ctx(gatewayEdge()), id)).toMatchObject({ success: false });
      expect(await linha(id)).toMatchObject({ envioIncerto: true, status: 'queued' });
      mock.cenarioStatus = 'normal';
      mock.autoriza(invoiceId);
      await consultarStatusNfeServico(ctx(gatewayEdge()), id);
      expect(await linha(id)).toMatchObject({ envioIncerto: false, status: 'issued' });
    });
  });

  // ── 9–12, 24–26, 30. Webhook ───────────────────────────────────────────────
  describe('Edge nfe-webhook', () => {
    it('26. mesma entrega 10× simultânea: um evento, um estado, uma auditoria', async () => {
      const { id, invoiceId } = await emitido();
      mock.autoriza(invoiceId);
      const entrega = mock.entregaWebhook(invoiceId, 'nfe.issued', `dlv-dup-${id}`);
      const rs = await Promise.all(Array.from({ length: 10 }, () => webhook(entrega)));
      expect(rs.every((r) => r.status === 200)).toBe(true);
      expect(rs.filter((r) => r.corpo.resultado === 'processado')).toHaveLength(1);
      expect(rs.filter((r) => r.corpo.resultado === 'duplicado')).toHaveLength(9);
      const evs = await eventosNotaas(invoiceId);
      expect(evs).toHaveLength(1);
      expect(evs[0]).toMatchObject({ nfeDocumentoId: id, assinaturaVerificada: true });
      expect(evs[0].processadoEm).not.toBeNull();
      expect((await linha(id)).status).toBe('issued');
      expect(quantos(await eventosDe(id), 'NFE_STATUS_ATUALIZADO')).toBe(1);
      // reentrega tardia da Notaas: duplicada
      expect(await webhook(entrega)).toMatchObject({ status: 200, corpo: { resultado: 'duplicado' } });
      expect(mock.chamadas).toHaveLength(1);
    });

    it('6D.6: payload do evento é gravado como OBJETO jsonb (não string JSON dupla-codificada)', async () => {
      const { invoiceId } = await emitido();
      mock.autoriza(invoiceId);
      const entrega = mock.entregaWebhook(invoiceId, 'nfe.issued', `dlv-jsonb-${invoiceId}`);
      expect(await webhook(entrega)).toMatchObject({ status: 200, corpo: { resultado: 'processado' } });
      const [ev] = await banco.sql<{ tipo: string; evento: string | null; invoice: string | null; cstat: string | null }[]>`
        select jsonb_typeof(payload) as tipo, payload->>'event' as evento,
               payload->'data'->>'invoiceId' as invoice, payload->'data'->>'cStat' as cstat
          from nfe_eventos where delivery_id = ${`dlv-jsonb-${invoiceId}`}`;
      expect(ev).toMatchObject({ tipo: 'object', evento: 'nfe.issued', invoice: invoiceId });
      expect(ev.cstat).toMatch(/^\d+$/);
    });

    it('11. issued → issued → issued (entregas diferentes): permanece issued, sem efeito duplicado', async () => {
      const { id, invoiceId } = await emitido();
      mock.autoriza(invoiceId);
      for (let i = 0; i < 3; i++) expect((await webhook(mock.entregaWebhook(invoiceId, 'nfe.issued'))).status).toBe(200);
      expect(await eventosNotaas(invoiceId)).toHaveLength(3);
      expect((await linha(id)).status).toBe('issued');
      expect(quantos(await eventosDe(id), 'NFE_STATUS_ATUALIZADO')).toBe(1);
    });

    it('11. processing → issued → processing = issued; issued → queued = issued', async () => {
      const { id, invoiceId } = await emitido();
      mock.muda(invoiceId, 'processing');
      await consultarStatusNfeServico(ctx(gatewayEdge()), id);
      expect((await linha(id)).status).toBe('processing');
      mock.autoriza(invoiceId);
      await webhook(mock.entregaWebhook(invoiceId, 'nfe.issued'));
      expect((await linha(id)).status).toBe('issued');
      for (const velho of ['processing', 'queued'] as const) {
        mock.filaStatus = [velho];
        const r = await consultarStatusNfeServico(ctx(gatewayEdge()), id);
        expect(r).toMatchObject({ success: true, data: { alterado: false, documento: { status: 'issued' } } });
        expect(r.success && r.data.avisos.map((a) => a.codigo)).toContain('REGRESSAO_IGNORADA');
      }
      expect((await linha(id)).status).toBe('issued');
    });

    it('24. webhook autoriza antes da consulta; a consulta devolve processing antigo → issued', async () => {
      const { id, invoiceId } = await emitido();
      mock.autoriza(invoiceId);
      await webhook(mock.entregaWebhook(invoiceId, 'nfe.issued'));
      const d1 = await linha(id);
      expect(d1).toMatchObject({ status: 'issued', numero: null, serie: null }); // webhook não traz número/série
      mock.filaStatus = ['processing'];
      await chama('nfe-status', { documentoId: id });
      expect((await linha(id)).status).toBe('issued');
      // consulta atual completa número e série sem mexer no resto
      await consultarStatusNfeServico(ctx(gatewayEdge()), id);
      const d2 = await linha(id);
      expect(d2).toMatchObject({ status: 'issued', chaveAcesso: d1.chaveAcesso, protocolo: d1.protocolo, numero: expect.any(Number), serie: 1 });
      expect(await eventosDe(id)).toEqual(['NFE_EMISSAO_INICIADA', 'NFE_ENVIO_ACEITO', 'NFE_STATUS_ATUALIZADO', 'NFE_DADOS_FISCAIS_COMPLEMENTADOS']);
    });

    it('25. consulta autoriza antes do webhook: continua issued, nada duplicado, dados iguais', async () => {
      const { id, invoiceId } = await emitido();
      const nota = mock.autoriza(invoiceId);
      await consultarStatusNfeServico(ctx(gatewayEdge()), id);
      const antes = await linha(id);
      const r = await webhook(mock.entregaWebhook(invoiceId, 'nfe.issued'));
      expect(r).toMatchObject({ status: 200, corpo: { resultado: 'processado', aplicado: 'igual' } });
      const depois = await linha(id);
      expect(depois).toMatchObject({ status: 'issued', chaveAcesso: nota.chaveAcesso, protocolo: nota.protocolo, numero: nota.numero });
      expect({ ...depois, updatedAt: null }).toEqual({ ...antes, updatedAt: null });
      expect(quantos(await eventosDe(id), 'NFE_STATUS_ATUALIZADO')).toBe(1);
    });

    it('30. consulta começa (processing), webhook issued chega no meio, consulta termina: não sobrescreve', async () => {
      const { id, invoiceId } = await emitido();
      mock.filaStatus = ['processing'];
      mock.atrasoStatusMs = 800;
      let chegou!: () => void;
      const consultaChegou = new Promise<void>((r) => (chegou = r));
      mock.aoConsultar = () => chegou();
      const consultaA = consultarStatusNfeServico(ctx(gatewayEdge()), id);
      await consultaChegou;
      mock.autoriza(invoiceId);
      expect(await webhook(mock.entregaWebhook(invoiceId, 'nfe.issued'))).toMatchObject({ corpo: { aplicado: 'aplicar' } });
      const r = await consultaA;
      expect(r).toMatchObject({ success: true, data: { documento: { status: 'issued' } } });
      expect((await linha(id)).status).toBe('issued');
      expect(quantos(await eventosDe(id), 'NFE_STATUS_ATUALIZADO')).toBe(1);
    });

    it('12. status × webhook simultâneos (5 rodadas, conexões independentes): sempre um issued consistente', async () => {
      for (let rodada = 0; rodada < 5; rodada++) {
        const { id, invoiceId } = await emitido();
        const nota = mock.autoriza(invoiceId);
        const [st, wh] = await Promise.all([
          consultarStatusNfeServico(ctx(gatewayEdge()), id),
          webhook(mock.entregaWebhook(invoiceId, 'nfe.issued')),
        ]);
        expect(st.success).toBe(true);
        expect(wh.status).toBe(200);
        expect(await linha(id)).toMatchObject({ status: 'issued', invoiceId, chaveAcesso: nota.chaveAcesso, protocolo: nota.protocolo });
        expect(quantos(await eventosDe(id), 'NFE_STATUS_ATUALIZADO')).toBe(1);
      }
    });

    it('nfe.error aplica erro; a Notaas reprocessa e nfe.issued autoriza; nfe.cancelled cancela', async () => {
      const { id, invoiceId } = await emitido();
      mock.rejeita(invoiceId);
      await webhook(mock.entregaWebhook(invoiceId, 'nfe.error'));
      expect(await linha(id)).toMatchObject({ status: 'error', codigoStatus: 225 });
      mock.autoriza(invoiceId);
      await webhook(mock.entregaWebhook(invoiceId, 'nfe.issued'));
      expect(await linha(id)).toMatchObject({ status: 'issued', codigoStatus: 100 });
      await webhook(mock.entregaWebhook(invoiceId, 'nfe.error')); // antigo: ignorado
      expect((await linha(id)).status).toBe('issued');
      await webhook(mock.entregaWebhook(invoiceId, 'nfe.cancelled'));
      const d = await linha(id);
      expect(d.status).toBe('cancelled');
      expect(d.protocolo).not.toBe('135260000000999'); // protocolo do cancelamento não substitui o da autorização
    });
  });

  // ── 17/27. Next sem resposta da Edge ───────────────────────────────────────
  describe('17/27. Next perde a resposta da Edge', () => {
    const edgeQueSome = (): GatewayNfe => ({
      modo: 'edge',
      async emitir(p) { await gatewayEdge().emitir(p); throw new Error('resposta perdida'); },
      async consultarStatus(p) { return gatewayEdge().consultarStatus(p); },
      // 6D.10: a prontidão é a da Edge real (Deno)
      async verificarEmissao() { return gatewayEdge().verificarEmissao!(); },
    });
    async function emiteCom(g: GatewayNfe) {
      const { vendaId } = await criarVenda(banco.db);
      const prep = await prepararNfeServico(ctx(g), vendaId);
      const r = await emitirNfeHomologacaoServico(ctx(g), vendaId, prep.success ? prep.data.payloadHash! : '');
      if (!r.success) throw new Error(r.error);
      return { r, vendaId, hash: prep.success ? prep.data.payloadHash! : '', d: await linha(r.data.documento.id) };
    }

    it('B. Edge gravou queued + invoiceId: o Next relê e aceita, sem marcar incerto', async () => {
      const { r, d } = await emiteCom(edgeQueSome());
      expect(d).toMatchObject({ status: 'queued', envioIncerto: false });
      expect(d.invoiceId).toBeTruthy();
      expect(r.data.documento.situacao).toBe('NA_FILA_NOTAAS');
      expect(mock.chamadas).toHaveLength(1);
    });

    it('C. Edge gravou envio_incerto: o Next preserva (detalhes da Edge)', async () => {
      mock.cenario = '500';
      const { r, d } = await emiteCom(edgeQueSome());
      expect(d).toMatchObject({ status: 'submitting', envioIncerto: true, envioProcessandoEm: null });
      expect(d.erroDetalhes).toMatchObject({ origem: 'notaas', motivo: 'erro_servidor' });
      expect(r.data.avisos.map((a) => a.codigo)).toContain('ENVIO_INCERTO');
      expect(mock.chamadas).toHaveLength(1);
    });

    it('D. Edge gravou error: o Next preserva', async () => {
      mock.cenario = '400';
      const { d } = await emiteCom(edgeQueSome());
      expect(d).toMatchObject({ status: 'error', envioIncerto: false });
      expect(d.erroDetalhes).toMatchObject({ origem: 'notaas', httpStatus: 400 });
      expect(mock.chamadas).toHaveLength(1);
    });

    it('6D.10 — Edge totalmente inalcançável: a prontidão falha e nada é criado nem enviado', async () => {
      const fechada = criarGatewayEdge({ urlFuncoes: `http://127.0.0.1:${await portaLivre()}`, segredo: SEGREDO, timeoutMs: 5_000, timeoutProntidaoMs: 5_000 });
      const { vendaId } = await criarVenda(banco.db);
      const prep = await prepararNfeServico(ctx(fechada), vendaId);
      const r = await emitirNfeHomologacaoServico(ctx(fechada), vendaId, prep.success ? prep.data.payloadHash! : '');
      expect(r).toMatchObject({ success: false, codigo: 'EMISSAO_NAO_AUTORIZADA' });
      const [{ n }] = await banco.sql<{ n: number }[]>`select count(*)::int n from nfe_documentos where origem_id = ${vendaId}`;
      expect(n).toBe(0);
      expect(mock.chamadas).toHaveLength(0);
    });

    it('E. Edge inalcançável no envio (prontidão confirmada, nunca adquiriu): erro comprovado, reenvio explícito libera UMA nova tentativa', async () => {
      // Garantia anterior preservada: a prontidão respondeu, mas a nfe-emitir
      // ficou inalcançável no envio.
      const fechadaNoEnvio: GatewayNfe = {
        ...criarGatewayEdge({ urlFuncoes: `http://127.0.0.1:${await portaLivre()}`, segredo: SEGREDO, timeoutMs: 5_000 }),
        verificarEmissao: () => gatewayEdge().verificarEmissao!(),
      };
      const { r, d } = await emiteCom(fechadaNoEnvio);
      expect(d).toMatchObject({ status: 'error', envioIncerto: false, envioProcessandoEm: null, invoiceId: null });
      expect(d.erroDetalhes).toMatchObject({ tipo: 'sem_resposta_edge', prova: 'processamento_nao_adquirido' });
      expect(r.data.avisos.map((a) => a.codigo)).toEqual(['EMISSAO_NAO_REALIZADA']);
      expect(mock.chamadas).toHaveLength(0);
      // a Edge (se o pedido chegasse atrasado) já não adquire
      expect(await chama('nfe-emitir', { documentoId: d.id })).toMatchObject({ status: 409, corpo: { motivo: 'ja_processado' } });
      const t2 = await reenviarNfeAposErroServico(ctx(gatewayEdge()), d.id, 'função não respondeu', await hashAtualDoDocumento(banco.db, d.id));
      expect(t2).toMatchObject({ success: true, data: { resultado: 'NOVA_TENTATIVA', novaTentativa: { tentativa: 2, status: 'queued' } } });
      expect(mock.chamadas).toHaveLength(1);
      expect((await linha(d.id)).status).toBe('error');
    });
  });

  // ── 14–16, 22. Conciliação ─────────────────────────────────────────────────
  describe('conciliação', () => {
    it('B (inexistente): incerto → error com histórico; o reenvio cria t2, nunca reusa t1', async () => {
      const { id } = await emitidoCom('500');
      const antes = await linha(id);
      const r = await conciliarNfeServico(ctx(gatewayEdge()), id, { tipo: 'CONFIRMAR_INEXISTENTE' }, 'Conferido no painel: não existe');
      expect(r).toMatchObject({ success: true, data: { resultado: 'RESOLVIDA_SEM_NFE', documento: { status: 'error', situacao: 'ERRO_CONFIRMADO' } } });
      const d = await linha(id);
      expect(d).toMatchObject({ status: 'error', envioIncerto: false, envioProcessandoEm: null, invoiceId: null });
      expect(d.erroDetalhes).toMatchObject({ origem: 'conciliacao', decisao: 'CONFIRMAR_INEXISTENTE', estadoAnterior: { envioIncerto: true, detalhes: antes.erroDetalhes } });
      expect(quantos(await eventosDe(id), 'NFE_CONCILIACAO_RESOLVIDA')).toBe(1);
      const emissoes = mock.chamadas.length;
      const t2 = await reenviarNfeAposErroServico(ctx(gatewayEdge()), id, 'nova tentativa após conciliação', await hashAtualDoDocumento(banco.db, id));
      expect(t2).toMatchObject({ success: true, data: { novaTentativa: { tentativa: 2, documentoAnteriorId: id, status: 'queued' } } });
      expect(mock.chamadas).toHaveLength(emissoes + 1);
      expect((await linha(id)).tentativa).toBe(1);
    });

    it('recusas: sem motivo, decisão inválida, documento com resultado, ou ainda em processamento', async () => {
      const { id } = await emitidoCom('500');
      expect(await conciliarNfeServico(ctx(gatewayEdge()), id, { tipo: 'CONFIRMAR_INEXISTENTE' }, '  ')).toMatchObject({ success: false, codigo: 'MOTIVO_OBRIGATORIO' });
      expect(await conciliarNfeServico(ctx(gatewayEdge()), id, { tipo: 'APAGAR' } as never, 'x')).toMatchObject({ success: false, codigo: 'PARAMETRO_INVALIDO' });
      const q = await emitido();
      expect(await conciliarNfeServico(ctx(gatewayEdge()), q.id, { tipo: 'CONFIRMAR_INEXISTENTE' }, 'x')).toMatchObject({ success: false, codigo: 'CONCILIACAO_NAO_PERMITIDA' });
      // reivindicado há pouco, depois com marcador recente (a Edge pode estar
      // trabalhando): nem "inexistente", nem vínculo
      const semEnvio: GatewayNfe = {
        modo: 'mock',
        async emitir() { return { tipo: 'ignorada', motivo: 'nao_reivindicado', mensagem: 'teste: não envia' }; },
        async consultarStatus() { return { tipo: 'falha', motivo: 'recusada', mensagem: 'teste' }; },
        // 6D.10: dublê da Edge também responde à nfe-prontidao (emissão habilitada)
        async verificarEmissao() { return { tipo: 'prontidao', emissaoHabilitada: true, producaoHabilitada: false, conferenciaAmbienteNotaas: false }; },
      };
      const { vendaId } = await criarVenda(banco.db);
      const prep = await prepararNfeServico(ctx(semEnvio), vendaId);
      const r = await emitirNfeHomologacaoServico(ctx(semEnvio), vendaId, prep.success ? prep.data.payloadHash! : '');
      const pendente = r.success ? r.data.documento.id : '';
      expect(await linha(pendente)).toMatchObject({ status: 'submitting', envioProcessandoEm: null, envioIncerto: false });
      expect(await conciliarNfeServico(ctx(gatewayEdge()), pendente, { tipo: 'CONFIRMAR_INEXISTENTE' }, 'x')).toMatchObject({ success: false, codigo: 'CONCILIACAO_NAO_PERMITIDA' });
      await banco.sql`update nfe_documentos set envio_processando_em = now() where id = ${pendente}`;
      expect(await conciliarNfeServico(ctx(gatewayEdge()), pendente, { tipo: 'CONFIRMAR_INEXISTENTE' }, 'x')).toMatchObject({ success: false, codigo: 'CONCILIACAO_NAO_PERMITIDA' });
      expect(await conciliarNfeServico(ctx(gatewayEdge()), pendente, { tipo: 'VINCULAR_INVOICE', invoiceId: '00000000-0000-4000-9000-000000000001' }, 'x')).toMatchObject({ success: false, codigo: 'CONCILIACAO_NAO_PERMITIDA' });
      expect(mock.consultas).toHaveLength(0);
    });

    it('22. Edge cai com a Notaas já tendo recebido: ZERO novas emissões; só a conciliação resolve', async () => {
      const outra = await subirOutraEdge();
      mock.atrasoMs = 400;
      mock.aoReceber = () => outra.processo.kill();
      const g = gatewayEdge(outra.url);
      const { vendaId } = await criarVenda(banco.db);
      const prep = await prepararNfeServico(ctx(g), vendaId);
      const hash = prep.success ? prep.data.payloadHash! : '';
      const r = await emitirNfeHomologacaoServico(ctx(g), vendaId, hash);
      const id = r.success ? r.data.documento.id : '';
      await esperar(600); // o mock termina de "criar" a nota na Notaas
      mock.aoReceber = null;
      mock.atrasoMs = 0;
      const invoicePerdido = mock.ultimoInvoice();
      const abandonado = await linha(id);
      expect(abandonado).toMatchObject({ status: 'submitting', invoiceId: null, envioIncerto: false });
      expect(abandonado.envioProcessandoEm).not.toBeNull();
      expect(mock.chamadas).toHaveLength(1);

      // status (Next e Edge), novo clique, chamada direta, reenvio, conciliação precoce
      const st = await consultarStatusNfeServico(ctx(gatewayEdge()), id);
      expect(st).toMatchObject({ success: true, data: { documento: { situacao: 'EM_PROCESSAMENTO_OU_CONCILIACAO' } } });
      expect(await chama('nfe-status', { documentoId: id })).toMatchObject({ corpo: { tipo: 'sem_invoice', situacao: 'EM_PROCESSAMENTO_OU_CONCILIACAO' } });
      expect(await emitirNfeHomologacaoServico(ctx(gatewayEdge()), vendaId, hash)).toMatchObject({ success: true, data: { resultado: 'JA_EXISTIA' } });
      expect(await chama('nfe-emitir', { documentoId: id })).toMatchObject({ status: 409, corpo: { motivo: 'em_processamento' } });
      expect(await reenviarNfeAposErroServico(ctx(gatewayEdge()), id, 'tentar', await hashAtualDoDocumento(banco.db, id))).toMatchObject({ success: false, codigo: 'ESTADO_NAO_PERMITE' });
      expect(await conciliarNfeServico(ctx(gatewayEdge()), id, { tipo: 'CONFIRMAR_INEXISTENTE' }, 'cedo demais')).toMatchObject({ success: false, codigo: 'CONCILIACAO_NAO_PERMITIDA' });
      expect(await conciliarNfeServico(ctx(gatewayEdge()), id, { tipo: 'VINCULAR_INVOICE', invoiceId: invoicePerdido }, 'cedo demais')).toMatchObject({ success: false, codigo: 'CONCILIACAO_NAO_PERMITIDA' });
      expect(await linha(id)).toEqual(abandonado);

      // o tempo passa (marcador de 20 min): continua bloqueado, agora "conciliação necessária"
      await comoReplica((tx) => tx`update nfe_documentos set envio_processando_em = now() - interval '20 minutes' where id = ${id}`);
      const st2 = await consultarStatusNfeServico(ctx(gatewayEdge()), id);
      expect(st2.success && st2.data.avisos.map((a) => a.codigo)).toEqual(['CONCILIACAO_NECESSARIA']);
      expect(await chama('nfe-emitir', { documentoId: id })).toMatchObject({ status: 409 });
      expect(await emitirNfeHomologacaoServico(ctx(gatewayEdge()), vendaId, hash)).toMatchObject({ success: true, data: { resultado: 'JA_EXISTIA' } });
      expect(mock.consultas).toHaveLength(0);

      // a Notaas autoriza e avisa por webhook: sem invoiceId gravado, o evento fica órfão
      mock.autoriza(invoicePerdido);
      expect(await webhook(mock.entregaWebhook(invoicePerdido, 'nfe.issued'))).toMatchObject({ corpo: { resultado: 'orfao' } });
      expect((await linha(id)).status).toBe('submitting');
      // e o evento órfão impede declarar "não existe"
      expect(await conciliarNfeServico(ctx(gatewayEdge()), id, { tipo: 'CONFIRMAR_INEXISTENTE' }, 'não achei')).toMatchObject({ success: false, codigo: 'EVENTOS_ORFAOS_PENDENTES' });

      // vínculo com nota que não é deste documento: recusado, nada gravado
      const estranha = mock.criaNotaExterna({ status: 'issued', chaveAcesso: '31260911444777000161550010009999991000999990', numero: 999999, cStat: 100, xMotivo: 'Autorizado', dhRecbto: new Date().toISOString(), payload: { dest: { cnpj: '99888777000166' }, pagamentos: [{ valor: 1480 }] } });
      expect(await conciliarNfeServico(ctx(gatewayEdge()), id, { tipo: 'VINCULAR_INVOICE', invoiceId: estranha.invoiceId }, 'achei')).toMatchObject({ success: false, codigo: 'EVIDENCIA_INSUFICIENTE' });
      expect(await conciliarNfeServico(ctx(gatewayEdge()), id, { tipo: 'VINCULAR_INVOICE', invoiceId: '00000000-0000-4000-9000-00000000dead' }, 'achei')).toMatchObject({ success: false, codigo: 'EVIDENCIA_INSUFICIENTE' });
      expect((await linha(id)).invoiceId).toBeNull();

      // vínculo certo: a Edge consulta a Notaas e aplica o estado REAL
      const ok = await conciliarNfeServico(ctx(gatewayEdge()), id, { tipo: 'VINCULAR_INVOICE', invoiceId: invoicePerdido }, 'achei no painel da Notaas');
      expect(ok).toMatchObject({ success: true, data: { resultado: 'CONCILIADA', documento: { status: 'issued', invoiceId: invoicePerdido, situacao: 'AUTORIZADA' } } });
      const d = await linha(id);
      expect(d).toMatchObject({ status: 'issued', invoiceId: invoicePerdido, envioIncerto: false, envioProcessandoEm: null, codigoStatus: 100 });
      expect(d.chaveAcesso).toMatch(/^\d{44}$/);
      expect(quantos(await eventosDe(id), 'NFE_CONCILIACAO_RESOLVIDA')).toBe(1);
      const [ev] = await eventosNotaas(invoicePerdido);
      expect(ev).toMatchObject({ nfeDocumentoId: id });
      expect(ev.processadoEm).not.toBeNull();

      // e, do começo ao fim, uma única chamada de emissão
      expect(mock.chamadas).toHaveLength(1);
    });

    it('vínculo com invoiceId de outro documento é recusado', async () => {
      const { id } = await emitidoCom('500');
      const outro = await emitido();
      const r = await conciliarNfeServico(ctx(gatewayEdge()), id, { tipo: 'VINCULAR_INVOICE', invoiceId: outro.invoiceId }, 'engano');
      expect(r).toMatchObject({ success: false, codigo: 'CONCILIACAO_NAO_PERMITIDA' });
      expect((await linha(id)).invoiceId).toBeNull();
    });

    it('conciliação enquanto o webhook da mesma nota chega: um único resultado consistente', async () => {
      for (let rodada = 0; rodada < 3; rodada++) {
        mock.cenario = 'timeout'; // a Notaas cria; a resposta nunca chega → incerto
        const { vendaId } = await criarVenda(banco.db);
        const g = gatewayEdge();
        const prep = await prepararNfeServico(ctx(g), vendaId);
        const r = await emitirNfeHomologacaoServico(ctx(g), vendaId, prep.success ? prep.data.payloadHash! : '');
        mock.cenario = '202';
        const id = r.success ? r.data.documento.id : '';
        expect(await linha(id)).toMatchObject({ envioIncerto: true });
        const inv = mock.ultimoInvoice();
        mock.autoriza(inv);
        const [c, w] = await Promise.all([
          conciliarNfeServico(ctx(gatewayEdge()), id, { tipo: 'VINCULAR_INVOICE', invoiceId: inv }, 'achei'),
          webhook(mock.entregaWebhook(inv, 'nfe.issued')),
        ]);
        expect(c).toMatchObject({ success: true, data: { resultado: 'CONCILIADA' } });
        expect(w.status).toBe(200);
        expect(await linha(id)).toMatchObject({ status: 'issued', invoiceId: inv, envioIncerto: false });
        expect(quantos(await eventosDe(id), 'NFE_CONCILIACAO_RESOLVIDA')).toBe(1);
      }
    });
  });

  // ── 20. Segurança do webhook ───────────────────────────────────────────────
  describe('20. segurança do webhook', () => {
    const totalEventos = async () => (await banco.db.select({ n: dsql<number>`count(*)::int` }).from(nfeEventos))[0].n;

    it('autenticação: sem assinatura, assinatura errada ou de outro corpo → 401, nada gravado; sem segredo → 503', async () => {
      const { invoiceId, id } = await emitido();
      mock.autoriza(invoiceId);
      const entrega = mock.entregaWebhook(invoiceId, 'nfe.issued');
      const n = await totalEventos();
      expect((await enviaWebhook(edge.url, entrega, { segredo: null })).status).toBe(401);
      expect((await enviaWebhook(edge.url, entrega, { segredo: 'errado' })).status).toBe(401);
      expect((await enviaWebhook(edge.url, entrega, { segredo: null, assinatura: assinaWebhook(SEGREDO_WEBHOOK, '{}') })).status).toBe(401);
      expect((await fetch(`${edge.url}/nfe-webhook`, { method: 'GET' })).status).toBe(405);
      const semSegredo = await subirOutraEdge('');
      expect((await enviaWebhook(semSegredo.url, entrega, { segredo: SEGREDO_WEBHOOK })).status).toBe(503);
      semSegredo.processo.kill();
      expect(await totalEventos()).toBe(n);
      expect((await linha(id)).status).toBe('queued');
    });

    it('corpo inválido, evento ausente ou desconhecido; payload gigante', async () => {
      const n = await totalEventos();
      expect((await webhook('{nao-json')).status).toBe(400);
      expect((await webhook([1, 2])).status).toBe(400);
      expect((await webhook({ deliveryId: 'x', data: {} })).status).toBe(400);
      expect(await webhook({ event: 'nfce.issued', data: {} })).toMatchObject({ status: 200, corpo: { resultado: 'ignorado' } });
      expect(await webhook({ event: 'nfe.hackeado', data: {} })).toMatchObject({ status: 200, corpo: { resultado: 'ignorado' } });
      const gigante = { event: 'nfe.issued', deliveryId: 'gigante', data: { invoiceId: 'x', lixo: 'a'.repeat(70 * 1024) } };
      expect((await webhook(gigante)).status).toBe(413);
      expect(await totalEventos()).toBe(n);
    });

    it('invoiceId inexistente ou ausente: evento órfão guardado, nenhum documento tocado', async () => {
      const { id } = await emitido();
      const antes = await linha(id);
      const r1 = await webhook({ event: 'nfe.issued', deliveryId: 'orfao-1', data: { invoiceId: '00000000-0000-4000-9000-0000000fffff', chaveAcesso: '31260911444777000161550010008888881000888880', cStat: 100 } });
      expect(r1).toMatchObject({ status: 200, corpo: { resultado: 'orfao' } });
      const r2 = await webhook({ event: 'nfe.issued', deliveryId: 'orfao-2', data: { cStat: 100 } });
      expect(r2).toMatchObject({ status: 200, corpo: { resultado: 'sem_invoice' } });
      const r3 = await webhook({ event: 'nfe.issued', deliveryId: 'orfao-3', data: { invoiceId: "x'; drop table nfe_documentos; --" } });
      expect(r3).toMatchObject({ status: 200, corpo: { resultado: 'sem_invoice' } });
      const orfaos = await banco.db.select().from(nfeEventos).where(isNull(nfeEventos.nfeDocumentoId));
      expect(orfaos.filter((o) => ['orfao-1', 'orfao-2', 'orfao-3'].includes(o.deliveryId!)).every((o) => o.processadoEm === null)).toBe(true);
      expect(await linha(id)).toEqual(antes);
    });

    it('chave de acesso que já é de outro documento: rejeitado e auditado, nada sobrescrito', async () => {
      const a = await emitido();
      const notaA = mock.autoriza(a.invoiceId);
      await consultarStatusNfeServico(ctx(gatewayEdge()), a.id);
      const b = await emitido();
      const entrega = mock.entregaWebhook(b.invoiceId, 'nfe.issued');
      Object.assign(entrega.data as object, { chaveAcesso: notaA.chaveAcesso, nProt: '1', cStat: 100 });
      expect(await webhook(entrega)).toMatchObject({ status: 200, corpo: { aplicado: 'conflito:chave_de_outro_documento' } });
      expect(await linha(b.id)).toMatchObject({ status: 'queued', chaveAcesso: null });
      expect(await eventosDe(b.id)).toContain('NFE_WEBHOOK_REJEITADO');
      expect((await linha(a.id)).chaveAcesso).toBe(notaA.chaveAcesso);
    });

    it('strings maliciosas, segredo no corpo e campos injetados: limpos, cortados ou descartados', async () => {
      const alvo = await emitido();
      const vizinho = await emitido();
      const vizinhoAntes = await linha(vizinho.id);
      mock.autoriza(alvo.invoiceId);
      const entrega = mock.entregaWebhook(alvo.invoiceId, 'nfe.issued', 'malicioso');
      Object.assign(entrega, { documentoId: vizinho.id, ambiente: 'producao' });
      Object.assign(entrega.data as object, {
        xMotivo: `Autorizado \u0000\u0007<script>alert(1)</script> '; drop table audit_logs; -- ${SEGREDO_WEBHOOK} ntaas_vazada123 ${'y'.repeat(3000)}`,
        status: 'cancelled',
        nfeDocumentoId: vizinho.id,
        invoiceIdVizinho: vizinho.invoiceId,
      });
      expect(await webhook(entrega)).toMatchObject({ status: 200, corpo: { resultado: 'processado' } });
      const d = await linha(alvo.id);
      expect(d.status).toBe('issued'); // o evento manda, não data.status
      expect(d.motivo!.length).toBeLessThanOrEqual(500);
      for (const proibido of [SEGREDO_WEBHOOK, 'ntaas_vazada123', '\u0000', '\u0007']) expect(d.motivo).not.toContain(proibido);
      const [ev] = await banco.db.select().from(nfeEventos).where(eq(nfeEventos.deliveryId, 'malicioso'));
      const guardado = JSON.stringify(ev.payload);
      for (const proibido of [SEGREDO_WEBHOOK, 'ntaas_vazada123', 'nfeDocumentoId', 'invoiceIdVizinho', '"documentoId"', '"ambiente"', '"status"', 'yyyyyyyyyy'.repeat(60)]) {
        expect(guardado).not.toContain(proibido);
      }
      expect(await linha(vizinho.id)).toEqual(vizinhoAntes);
      expect(await banco.db.select({ n: dsql<number>`count(*)::int` }).from(auditLogs)).toBeTruthy(); // tabela intacta
    });
  });

  // ── 18/31/35. Efeitos, auditoria e logs ────────────────────────────────────
  describe('efeitos, auditoria e logs', () => {
    // 6D.7: o Drizzle reparseia jsonb-string na leitura; a prova é no SQL.
    it('6D.7: nada que as Edges gravaram ficou como string JSON dentro de jsonb', async () => {
      const porEdge = await banco.sql<{ ua: string; n: number; ruins: number }[]>`
        select user_agent ua, count(*)::int n,
               count(*) filter (where jsonb_typeof(dados_novos) is distinct from 'object'
                                   or coalesce(jsonb_typeof(dados_antigos), 'object') <> 'object')::int ruins
          from audit_logs where user_agent like 'supabase-edge/%' group by 1 order by 1`;
      expect(porEdge.map((l) => l.ua)).toEqual(expect.arrayContaining(['supabase-edge/nfe-emitir', 'supabase-edge/nfe-status', 'supabase-edge/nfe-webhook']));
      expect(porEdge.every((l) => l.ruins === 0)).toBe(true);

      // caminhos cobertos: aplicaInforme (status/webhook), validação, webhook rejeitado
      const eventos = (await banco.sql<{ e: string }[]>`
        select distinct dados_novos->>'evento' e from audit_logs where user_agent like 'supabase-edge/%'`).map((l) => l.e);
      expect(eventos).toEqual(expect.arrayContaining(['NFE_STATUS_ATUALIZADO', 'NFE_WEBHOOK_REJEITADO', 'NFE_CONFIGURACAO_VALIDADA']));
      const [rej] = await banco.sql<{ motivo: string }[]>`
        select dados_novos->>'motivo' motivo from audit_logs where dados_novos->>'evento' = 'NFE_WEBHOOK_REJEITADO' limit 1`;
      expect(rej.motivo).toBe('chave_de_outro_documento');

      const [d] = await banco.sql<{ str: number; erro_obj: number; ret_obj: number; ev_str: number }[]>`
        select (select count(*)::int from nfe_documentos where jsonb_typeof(retorno_api) = 'string' or jsonb_typeof(erro_detalhes) = 'string') str,
               (select count(*)::int from nfe_documentos where jsonb_typeof(erro_detalhes) = 'object' and erro_detalhes->>'origem' in ('status', 'webhook')) erro_obj,
               (select count(*)::int from nfe_documentos where jsonb_typeof(retorno_api) = 'object') ret_obj,
               (select count(*)::int from nfe_eventos where jsonb_typeof(payload) <> 'object') ev_str`;
      expect(d.erro_obj).toBeGreaterThan(0); // erro_detalhes gravado pelo aplicaInforme
      expect(d.ret_obj).toBeGreaterThan(0);
      expect(d).toMatchObject({ str: 0, ev_str: 0 });
    });

    it('31. nenhuma venda mudou, estoque intacto, nenhuma conta a receber', async () => {
      const vs = await banco.db.select({ status: vendas.status, fat: vendas.dataFaturamento }).from(vendas);
      expect(vs.length).toBeGreaterThan(10);
      expect(vs.every((v) => v.status === 'APROVADA' && v.fat === null)).toBe(true);
      const ps = await banco.db.select({ e: produtos.estoqueAtual }).from(produtos);
      expect(ps.every((p) => p.e === '10.000')).toBe(true);
      const [{ n }] = await banco.db.select({ n: dsql<number>`count(*)::int` }).from(schema.contasReceber);
      expect(n).toBe(0);
    });

    it('19. auditoria: só INSERT/UPDATE, sem payload, snapshot, itens, CNPJ do cliente ou segredos', async () => {
      const linhas = await banco.db.select().from(auditLogs);
      expect(new Set(linhas.map((l) => l.acao))).toEqual(new Set(['INSERT', 'UPDATE']));
      const json = JSON.stringify(linhas);
      for (const proibido of [SEGREDO, API_KEY, SEGREDO_WEBHOOK, 'payload_envio', '"snapshot"', '"items"', CNPJ_CLIENTE_TESTE, 'NOTEBOOK', 'naturezaOperacao']) {
        expect(json).not.toContain(proibido);
      }
      const eventos = JSON.stringify(await banco.db.select().from(nfeEventos));
      for (const proibido of [SEGREDO, API_KEY, SEGREDO_WEBHOOK, CNPJ_CLIENTE_TESTE]) expect(eventos).not.toContain(proibido);
    });

    it('logs das Edges: sem segredo, API key, payload ou dados do cliente', async () => {
      const logs = edge.logs() + extras.map((e) => e.logs()).join('');
      expect(logs).toContain('[nfe-status] documento=');
      expect(logs).toContain('[nfe-webhook] evento=');
      expect(logs).toContain('[nfe-conciliar] documento=');
      for (const proibido of [SEGREDO, API_KEY, SEGREDO_WEBHOOK, 'ntaas_teste', 'x-api-key', 'x-fiscal-secret', '"items"', 'naturezaOperacao', CNPJ_CLIENTE_TESTE, 'CLIENTE TESTE', 'postgres://']) {
        expect(logs).not.toContain(proibido);
      }
    });
  });
});
