// @vitest-environment node
//
// E4.1 ponta a ponta, 100% local:
//   serviço do Next (E3) → gateway edge → Edge nfe-emitir REAL rodando no Deno
//   → mock HTTP da Notaas em 127.0.0.1 → Postgres descartável.
//
// Exige NFE_TEST_DATABASE_URL (Postgres local) e NFE_DENO_BIN (binário do
// Deno); sem eles, é pulado. A Edge sobe com --allow-net=127.0.0.1,localhost
// (o Deno recusa qualquer outro host) e o fetch do Node passa pela trava de
// rede local. API key e segredo interno são valores de teste gerados aqui.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { eq, sql as dsql } from 'drizzle-orm';
import * as schema from '@/db/schema';
import { nfeDocumentos, fiscalConfiguracoes } from '@/db/schema/fiscal';
import { vendas } from '@/db/schema/vendas';
import { produtos } from '@/db/schema/produtos';
import { auditLogs } from '@/db/schema/audit-logs';
import {
  emitirNfeHomologacaoServico,
  prepararNfeServico,
  reenviarNfeAposErroServico,
  type ContextoNfe,
} from '@/lib/fiscal/nfe-servico';
import { criarGatewayEdge } from '@/lib/fiscal/nfe-gateway-edge';
import type { GatewayNfe } from '@/lib/fiscal/nfe-gateway';
import { jsonCanonico } from '@/lib/fiscal/nfe-payload';
import { criarBancoDescartavel, temBancoDescartavel, type BancoDescartavel } from '../helpers/banco-descartavel';
import { ATOR_TESTE, CNPJ_CLIENTE_TESTE, REGRAS_TESTE, criarVenda, seedFiscal, hashAtualDoDocumento } from '../helpers/fixture-venda';
import { iniciarNotaasMock, INVOICE_FIXO, type CenarioNotaas, type NotaasMock } from '../helpers/notaas-mock';
import { instalaBloqueioRedeExterna } from '../helpers/rede-local';

const DENO = process.env.NFE_DENO_BIN ?? '';
const RAIZ = resolve(__dirname, '../..');
const habilitado = temBancoDescartavel && DENO !== '';

const SEGREDO = `teste-interno-${randomBytes(16).toString('hex')}`;
const API_KEY = `ntaas_teste_${randomBytes(12).toString('hex')}`;
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function portaLivre(): Promise<number> {
  return new Promise((r) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const porta = (s.address() as { port: number }).port;
      s.close(() => r(porta));
    });
  });
}

/** Só o necessário para o Deno rodar no Windows — nada do .env do projeto. */
function envMinimo(extra: Record<string, string>): NodeJS.ProcessEnv {
  const base: Record<string, string | undefined> = {};
  for (const k of ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'HOME', 'DENO_DIR']) {
    if (process.env[k]) base[k] = process.env[k];
  }
  // O projeto declara NODE_ENV obrigatório em ProcessEnv; o Deno não precisa dele.
  return { ...base, ...extra } as NodeJS.ProcessEnv;
}

describe.skipIf(!habilitado)('E4.1 — Edge nfe-emitir real (Deno) + mock local da Notaas', { timeout: 60_000 }, () => {
  let banco: BancoDescartavel;
  let mock: NotaasMock;
  let edge: ChildProcess;
  let edgeUrl = '';
  let logsEdge = '';
  let desfazTrava: () => void;

  const ctx = (gateway: GatewayNfe): ContextoNfe => ({ db: banco.db, gateway, ator: ATOR_TESTE, regras: REGRAS_TESTE, emissaoAutorizada: true });
  const gatewayEdge = (segredo = SEGREDO) => criarGatewayEdge({ urlFuncoes: edgeUrl, segredo, timeoutMs: 15_000 });
  /** Cria e reivindica o documento SEM chamar a Edge (a Edge é chamada à mão no teste). */
  const reivindicaSemEnviar: GatewayNfe = {
    modo: 'mock',
    async emitir() { return { tipo: 'ignorada', motivo: 'nao_reivindicado', mensagem: 'teste: não envia' }; },
    async consultarStatus() { return { tipo: 'falha', motivo: 'recusada', mensagem: 'teste' }; },
    // 6D.10: dublê da Edge também responde à nfe-prontidao (emissão habilitada)
    async verificarEmissao() { return { tipo: 'prontidao', emissaoHabilitada: true, producaoHabilitada: false, conferenciaAmbienteNotaas: false }; },
  };

  async function documentoReivindicado(opcoes?: Parameters<typeof criarVenda>[1]) {
    const { vendaId, produto1 } = await criarVenda(banco.db, opcoes);
    const prep = await prepararNfeServico(ctx(reivindicaSemEnviar), vendaId);
    if (!prep.success || !prep.data.payloadHash) throw new Error('preparação falhou');
    const r = await emitirNfeHomologacaoServico(ctx(reivindicaSemEnviar), vendaId, prep.data.payloadHash);
    if (!r.success) throw new Error(r.error);
    const [doc] = await banco.db.select().from(nfeDocumentos).where(eq(nfeDocumentos.id, r.data.documento.id));
    expect(doc).toMatchObject({ status: 'submitting', envioIncerto: false, invoiceId: null, envioProcessandoEm: null });
    expect(doc.envioIniciadoEm).not.toBeNull();
    return { doc, vendaId, produto1, hash: prep.data.payloadHash };
  }

  async function chamaEdge(corpo: unknown, headers: Record<string, string> = { 'x-fiscal-secret': SEGREDO }, init: RequestInit = {}) {
    const resp = await fetch(`${edgeUrl}/nfe-emitir`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: typeof corpo === 'string' ? corpo : JSON.stringify(corpo),
      ...init,
    });
    return { status: resp.status, corpo: (await resp.json()) as Record<string, unknown> };
  }

  const linha = async (id: string) => (await banco.db.select().from(nfeDocumentos).where(eq(nfeDocumentos.id, id)))[0];
  const auditoriaDe = (id: string) => banco.db.select().from(auditLogs).where(eq(auditLogs.registroId, id)).orderBy(auditLogs.createdAt);
  const eventos = async (id: string) => (await auditoriaDe(id)).map((a) => [a.acao, (a.dadosNovos as { evento: string }).evento, a.userName]);

  beforeAll(async () => {
    desfazTrava = instalaBloqueioRedeExterna();
    banco = await criarBancoDescartavel();
    await seedFiscal(banco.db, banco.sql);
    mock = await iniciarNotaasMock();
    expect(new URL(mock.baseUrl).hostname).toBe('127.0.0.1');

    ({ processo: edge, url: edgeUrl } = await subirEdge());
  }, 120_000);

  /**
   * Sobe uma instância da Edge real no Deno. Os logs de todas vão para logsEdge.
   * `flag` = NFE_EMISSAO_HABILITADA da Edge (E6A); null = variável ausente.
   */
  async function subirEdge(flag: string | null = 'true'): Promise<{ processo: ChildProcess; url: string }> {
    const porta = await portaLivre();
    const url = `http://127.0.0.1:${porta}`;
    const processo = spawn(DENO, [
      'run', '--no-lock', '--node-modules-dir=none', '--allow-env', '--allow-net=127.0.0.1,localhost',
      'supabase/functions/_testes/servidor-fiscal.ts',
    ], {
      cwd: RAIZ,
      env: envMinimo({
        PORTA_TESTE: String(porta),
        FISCAL_EDGE_SECRET: SEGREDO,
        NOTAAS_API_KEY: API_KEY,
        NOTAAS_BASE_URL: mock.baseUrl,
        NOTAAS_TIMEOUT_EMISSAO_MS: '1500',
        SUPABASE_DB_URL: banco.url,
        NO_COLOR: '1',
        ...(flag === null ? {} : { NFE_EMISSAO_HABILITADA: flag }),
      }),
    });
    let saida = '';
    const coleta = (d: Buffer) => { saida += d.toString(); logsEdge += d.toString(); };
    processo.stdout!.on('data', coleta);
    processo.stderr!.on('data', coleta);
    for (let i = 0; i < 600 && !saida.includes('SERVIDOR_TESTE_PRONTO'); i++) {
      if (processo.exitCode !== null) throw new Error(`Edge saiu: ${saida.slice(-2000)}`);
      await esperar(100);
    }
    if (!saida.includes('SERVIDOR_TESTE_PRONTO')) throw new Error(`Edge não subiu: ${saida.slice(-2000)}`);
    return { processo, url };
  }

  afterAll(async () => {
    edge?.kill();
    await mock?.encerrar();
    await banco?.encerrar();
    desfazTrava?.();
  }, 60_000);

  beforeEach(() => mock.reinicia('202'));

  // ── Autenticação e entrada ─────────────────────────────────────────────────
  describe('autenticação e entrada', () => {
    it('1/2. segredo interno ausente ou inválido → 401, nada enviado', async () => {
      const { doc } = await documentoReivindicado();
      expect(await chamaEdge({ documentoId: doc.id }, {})).toMatchObject({ status: 401, corpo: { tipo: 'recusada' } });
      expect(await chamaEdge({ documentoId: doc.id }, { 'x-fiscal-secret': 'errado' })).toMatchObject({ status: 401, corpo: { tipo: 'recusada' } });
      expect(mock.chamadas).toHaveLength(0);
      expect((await linha(doc.id)).status).toBe('submitting');
    });

    it('método diferente de POST → 405', async () => {
      const r = await fetch(`${edgeUrl}/nfe-emitir`, { method: 'GET', headers: { 'x-fiscal-secret': SEGREDO } });
      expect(r.status).toBe(405);
    });

    it('3. documentoId inválido, corpo com campos extras ou JSON quebrado → 400', async () => {
      const { doc } = await documentoReivindicado();
      expect((await chamaEdge({ documentoId: 'abc' })).status).toBe(400);
      expect((await chamaEdge({ documentoId: doc.id, payload: { modelo: 55 } })).status).toBe(400);
      expect((await chamaEdge({ documentoId: doc.id, ambiente: 'producao' })).status).toBe(400);
      expect((await chamaEdge('{nao-json')).status).toBe(400);
      expect(mock.chamadas).toHaveLength(0);
    });

    it('4. documento inexistente → 404 ignorada', async () => {
      expect(await chamaEdge({ documentoId: '00000000-0000-4000-8000-00000000abcd' })).toMatchObject({ status: 404, corpo: { tipo: 'ignorada', motivo: 'nao_encontrado' } });
      expect(mock.chamadas).toHaveLength(0);
    });

    it('6D.10 — segredo errado pelo gateway do Next: a prontidão recusa (401) e nada é criado nem enviado', async () => {
      const { vendaId } = await criarVenda(banco.db);
      const prep = await prepararNfeServico(ctx(gatewayEdge('errado')), vendaId);
      const r = await emitirNfeHomologacaoServico(ctx(gatewayEdge('errado')), vendaId, prep.success ? prep.data.payloadHash! : '');
      expect(r).toMatchObject({ success: false, codigo: 'EMISSAO_NAO_AUTORIZADA' });
      const [{ n }] = await banco.sql<{ n: number }[]>`select count(*)::int n from nfe_documentos where origem_id = ${vendaId}`;
      expect(n).toBe(0);
      expect(mock.chamadas).toHaveLength(0);
    });

    it('segredo errado só no envio (prontidão confirmada) → recusada, documento em error, nada enviado', async () => {
      // Garantia anterior preservada: se a nfe-emitir recusar a chamada, a
      // tentativa termina em error comprovado e nada sai para a Notaas.
      const hibrido: GatewayNfe = { ...gatewayEdge('errado'), verificarEmissao: () => gatewayEdge().verificarEmissao!() };
      const { vendaId } = await criarVenda(banco.db);
      const prep = await prepararNfeServico(ctx(hibrido), vendaId);
      const r = await emitirNfeHomologacaoServico(ctx(hibrido), vendaId, prep.success ? prep.data.payloadHash! : '');
      expect(r).toMatchObject({ success: true, data: { documento: { status: 'error', invoiceId: null } } });
      expect(mock.chamadas).toHaveLength(0);
    });
  });

  // ── E6A: segunda trava na própria Edge ─────────────────────────────────────
  describe('E6A — segunda trava: NFE_EMISSAO_HABILITADA da Edge', () => {
    const eventosFiscais = async () => (await banco.sql<{ n: number }[]>`select count(*)::int n from nfe_eventos`)[0].n;
    const chamaEm = async (url: string, corpo: unknown, headers: Record<string, string> = { 'x-fiscal-secret': SEGREDO }) => {
      const resp = await fetch(`${url}/nfe-emitir`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(corpo) });
      return { status: resp.status, corpo: (await resp.json()) as Record<string, unknown> };
    };

    const desabilitadas: Array<[string, string | null]> = [['ausente', null], ['"false"', 'false'], ['"sim" (inválido)', 'sim'], ['vazio', '']];
    for (const [nome, flag] of desabilitadas) {
      it(`flag ${nome} → 503 INTEGRACAO_DESATIVADA, Notaas com 0 chamadas, nada gravado`, async () => {
        const bloqueada = await subirEdge(flag);
        try {
          const { doc } = await documentoReivindicado();
          const auditAntes = (await auditoriaDe(doc.id)).length;
          const eventosAntes = await eventosFiscais();

          const r = await chamaEm(bloqueada.url, { documentoId: doc.id });
          expect(r.status).toBe(503);
          expect(r.corpo).toMatchObject({ tipo: 'recusada', httpStatus: 503 });
          expect(String(r.corpo.mensagem)).toContain('INTEGRACAO_DESATIVADA');

          expect(mock.chamadas).toHaveLength(0); // a prova: o cliente Notaas não foi chamado
          expect(await linha(doc.id)).toMatchObject({ status: 'submitting', invoiceId: null, envioProcessandoEm: null, envioIncerto: false });
          expect(await auditoriaDe(doc.id)).toHaveLength(auditAntes);
          expect(await eventosFiscais()).toBe(eventosAntes);
        } finally {
          bloqueada.processo.kill();
        }
      });
    }

    it('flag ausente: a autenticação continua vindo antes (sem segredo → 401, não 503)', async () => {
      const bloqueada = await subirEdge(null);
      try {
        const { doc } = await documentoReivindicado();
        expect(await chamaEm(bloqueada.url, { documentoId: doc.id }, {})).toMatchObject({ status: 401, corpo: { tipo: 'recusada' } });
        expect(await chamaEm(bloqueada.url, { documentoId: doc.id }, { 'x-fiscal-secret': 'errado' })).toMatchObject({ status: 401 });
        expect(mock.chamadas).toHaveLength(0);
      } finally {
        bloqueada.processo.kill();
      }
    });

    it('6D.10 — app liberado + Edge sem flag: o Next pergunta à nfe-prontidao e recusa ANTES de criar documento', async () => {
      const bloqueada = await subirEdge(null);
      try {
        const gw = criarGatewayEdge({ urlFuncoes: bloqueada.url, segredo: SEGREDO, timeoutMs: 15_000 });
        const { vendaId } = await criarVenda(banco.db);
        const prep = await prepararNfeServico(ctx(gw), vendaId);
        if (!prep.success || !prep.data.payloadHash) throw new Error('preparação falhou');
        const eventosAntes = await eventosFiscais();
        const r = await emitirNfeHomologacaoServico(ctx(gw), vendaId, prep.data.payloadHash);
        expect(r).toMatchObject({ success: false, codigo: 'EMISSAO_NAO_AUTORIZADA' });
        const [{ n }] = await banco.sql<{ n: number }[]>`select count(*)::int n from nfe_documentos where origem_id = ${vendaId}`;
        expect(n).toBe(0); // nenhuma tentativa criada
        expect(mock.chamadas).toHaveLength(0);
        expect(await eventosFiscais()).toBe(eventosAntes);
      } finally {
        bloqueada.processo.kill();
      }
    });

    it('6D.10 — nfe-prontidao no Deno: só booleano, mesma regra da nfe-emitir, autenticação antes', async () => {
      const chamaProntidao = async (url: string, headers: Record<string, string> = { 'x-fiscal-secret': SEGREDO }) => {
        const resp = await fetch(`${url}/nfe-prontidao`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{}' });
        return { status: resp.status, corpo: (await resp.json()) as Record<string, unknown> };
      };
      for (const [flag, esperado] of [['true', true], [null, false], ['false', false], ['TRUE', false], [' true', false]] as const) {
        const edge = await subirEdge(flag);
        try {
          expect(await chamaProntidao(edge.url)).toEqual({ status: 200, corpo: { tipo: 'prontidao', emissaoHabilitada: esperado, producaoHabilitada: false, conferenciaAmbienteNotaas: false } });
          expect((await chamaProntidao(edge.url, {})).status).toBe(401);
          expect((await chamaProntidao(edge.url, { 'x-fiscal-secret': 'errado' })).status).toBe(401);
        } finally {
          edge.processo.kill();
        }
      }
      expect(mock.chamadas).toHaveLength(0); // prontidão nunca fala com a Notaas
    });

    it('flag "true" só deixa seguir para as demais validações (mock local, nunca a Notaas real)', async () => {
      // As outras guardas continuam valendo com a trava aberta...
      expect(await chamaEdge({ documentoId: '00000000-0000-4000-8000-00000000abce' })).toMatchObject({ status: 404, corpo: { tipo: 'ignorada', motivo: 'nao_encontrado' } });
      expect(await chamaEdge({ documentoId: 'abc' })).toMatchObject({ status: 400 });
      expect(mock.chamadas).toHaveLength(0);
      // ...e só um documento reivindicado e válido chega ao mock, uma vez.
      const { doc } = await documentoReivindicado();
      expect(await chamaEdge({ documentoId: doc.id })).toMatchObject({ status: 200, corpo: { tipo: 'aceita' } });
      expect(mock.chamadas).toHaveLength(1);
      expect(new URL(mock.baseUrl).hostname).toBe('127.0.0.1');
    });
  });

  // ── Validações antes do envio ──────────────────────────────────────────────
  describe('validações antes do envio (nada sai para a Notaas)', () => {
    it('5. documento de produção com a configuração em homologação → rejeitada, error', async () => {
      const { doc } = await documentoReivindicado();
      // Forçado por fora dos gatilhos (o banco recusa isso desde a 0019).
      await banco.sql.begin(async (tx) => {
        await tx`set local session_replication_role = replica`;
        await tx`update nfe_documentos set ambiente = 'producao' where id = ${doc.id}`;
      });
      expect(await chamaEdge({ documentoId: doc.id })).toMatchObject({ status: 200, corpo: { tipo: 'rejeitada', codigo: 'EDGE_AMBIENTE' } });
      expect(mock.chamadas).toHaveLength(0);
      expect((await linha(doc.id)).status).toBe('error');
    });

    it('6. configuração fiscal inativa → rejeitada, error', async () => {
      const { doc } = await documentoReivindicado();
      await banco.db.update(fiscalConfiguracoes).set({ ativo: false });
      try {
        expect(await chamaEdge({ documentoId: doc.id })).toMatchObject({ corpo: { tipo: 'rejeitada', codigo: 'EDGE_CONFIG_INATIVA' } });
        expect(mock.chamadas).toHaveLength(0);
        expect((await linha(doc.id)).status).toBe('error');
      } finally {
        await banco.db.update(fiscalConfiguracoes).set({ ativo: true });
      }
    });

    it('7. status incompatível → 409 ignorada, sem gravar', async () => {
      const { doc } = await documentoReivindicado();
      await banco.db.update(nfeDocumentos).set({ status: 'error' }).where(eq(nfeDocumentos.id, doc.id));
      const antes = await linha(doc.id);
      expect(await chamaEdge({ documentoId: doc.id })).toMatchObject({ status: 409, corpo: { tipo: 'ignorada', motivo: 'ja_processado' } });
      expect(await linha(doc.id)).toEqual(antes);
      expect(mock.chamadas).toHaveLength(0);
    });

    it('8/9. payload ou hash ausentes → rejeitada (o banco já impede; aqui forçado)', async () => {
      for (const coluna of ['payload_envio', 'payload_hash'] as const) {
        const { doc } = await documentoReivindicado();
        await banco.sql`ALTER TABLE nfe_documentos DROP CONSTRAINT nfe_documentos_envio_payload_check`;
        try {
          await banco.sql.begin(async (tx) => {
            await tx`set local session_replication_role = replica`;
            await tx.unsafe(`update nfe_documentos set ${coluna} = null where id = '${doc.id}'`);
          });
          const r = await chamaEdge({ documentoId: doc.id });
          expect(r.corpo).toMatchObject({ tipo: 'rejeitada', codigo: coluna === 'payload_envio' ? 'EDGE_PAYLOAD_AUSENTE' : 'EDGE_HASH_AUSENTE' });
          expect(mock.chamadas).toHaveLength(0);
        } finally {
          await banco.sql.begin(async (tx) => {
            await tx`set local session_replication_role = replica`;
            await tx`update nfe_documentos set payload_envio = ${JSON.stringify(doc.payloadEnvio)}::jsonb, payload_hash = ${doc.payloadHash} where id = ${doc.id}`;
          });
          await banco.sql`ALTER TABLE nfe_documentos ADD CONSTRAINT nfe_documentos_envio_payload_check CHECK (envio_iniciado_em IS NULL OR (payload_envio IS NOT NULL AND payload_hash IS NOT NULL))`;
        }
      }
    });

    it('10. payload alterado no banco (hash divergente) → rejeitada, error, nada enviado', async () => {
      const { doc } = await documentoReivindicado();
      await banco.sql.begin(async (tx) => {
        await tx`set local session_replication_role = replica`;
        await tx`update nfe_documentos set payload_envio = jsonb_set(payload_envio, '{naturezaOperacao}', '"ADULTERADO"') where id = ${doc.id}`;
      });
      expect(await chamaEdge({ documentoId: doc.id })).toMatchObject({ corpo: { tipo: 'rejeitada', codigo: 'EDGE_HASH_DIVERGENTE' } });
      expect(mock.chamadas).toHaveLength(0);
      const d = await linha(doc.id);
      expect(d).toMatchObject({ status: 'error', envioIncerto: false, invoiceId: null });
      expect(d.erroDetalhes).toMatchObject({ origem: 'edge', codigo: 'EDGE_HASH_DIVERGENTE' });
    });

    it('11. envio não reivindicado pelo Next → 409, nada enviado', async () => {
      const { vendaId } = await criarVenda(banco.db);
      const prep = await prepararNfeServico(ctx(reivindicaSemEnviar), vendaId);
      const p = prep.success ? prep.data : null;
      const [d] = await banco.db.insert(nfeDocumentos).values({
        origemTipo: 'venda', origemId: vendaId, tentativa: 1, status: 'submitting', ambiente: 'homologacao',
        snapshot: p!.snapshot, payloadEnvio: p!.payload!, payloadHash: p!.payloadHash!,
      }).returning();
      expect(await chamaEdge({ documentoId: d.id })).toMatchObject({ status: 409, corpo: { motivo: 'nao_reivindicado' } });
      expect(mock.chamadas).toHaveLength(0);
      expect(await linha(d.id)).toMatchObject({ envioIncerto: false, envioIniciadoEm: null });
    });
  });

  // ── 202 ─────────────────────────────────────────────────────────────────────
  describe('202 da Notaas', () => {
    it('13–16. 202 válido: Edge grava invoiceId/queued ANTES de responder; corpo enviado = payload gravado', async () => {
      const { doc } = await documentoReivindicado();
      const r = await chamaEdge({ documentoId: doc.id });
      // Nenhum código do Next rodou depois desta resposta: se o invoiceId já
      // está no banco, foi a Edge que gravou, antes de responder.
      const d = await linha(doc.id);
      expect(r).toMatchObject({ status: 200, corpo: { tipo: 'aceita', status: 'queued', tpAmb: 2 } });
      expect(d.invoiceId).toBe(r.corpo.invoiceId);
      expect(d).toMatchObject({ status: 'queued', envioIncerto: false, envioProcessandoEm: null });
      expect(d.retornoApi).toMatchObject({ tipo: 'aceita', tpAmb: 2, alertaAmbiente: false });
      expect(d.tpAmb).toBe(2); // 6D.10: tpAmb informado no 202 vai para a coluna
      expect(await eventos(doc.id)).toEqual([
        ['INSERT', 'NFE_EMISSAO_INICIADA', 'Teste'],
        ['UPDATE', 'NFE_ENVIO_ACEITO', 'Edge nfe-emitir'],
      ]);
      // o que chegou à Notaas: exatamente o payload gravado, com x-api-key
      expect(mock.chamadas).toHaveLength(1);
      const recebido = mock.chamadas[0];
      expect(recebido.apiKey).toBe(API_KEY);
      expect(createHash('sha256').update(recebido.corpo, 'utf8').digest('hex')).toBe(doc.payloadHash);
      expect(JSON.parse(recebido.corpo)).toEqual(doc.payloadEnvio);
      for (const interno of [doc.id, doc.chaveIdempotencia, 'documentoId', 'user-teste', SEGREDO, 'chave_idempotencia']) {
        expect(recebido.corpo).not.toContain(interno);
      }
    });

    it('12/33. com invoiceId gravado: nova chamada é ignorada e o invoiceId não muda', async () => {
      const { doc } = await documentoReivindicado();
      const primeira = await chamaEdge({ documentoId: doc.id });
      expect(await chamaEdge({ documentoId: doc.id })).toMatchObject({ status: 409, corpo: { tipo: 'ignorada', motivo: 'ja_processado' } });
      await expect(banco.sql`update nfe_documentos set invoice_id = 'outro' where id = ${doc.id}`).rejects.toThrow(/uma vez só/);
      expect((await linha(doc.id)).invoiceId).toBe(primeira.corpo.invoiceId);
      expect(mock.chamadas).toHaveLength(1);
    });

    it('17. tpAmb = 1: invoiceId mantido, alerta registrado e devolvido', async () => {
      mock.reinicia('202_tpamb1');
      const { vendaId } = await criarVenda(banco.db);
      const prep = await prepararNfeServico(ctx(gatewayEdge()), vendaId);
      const r = await emitirNfeHomologacaoServico(ctx(gatewayEdge()), vendaId, prep.success ? prep.data.payloadHash! : '');
      expect(r.success && r.data.avisos.map((a) => a.codigo)).toContain('ALERTA_AMBIENTE_PRODUCAO');
      const id = r.success ? r.data.documento.id : '';
      const d = await linha(id);
      expect(d.invoiceId).toBeTruthy();
      expect(d.retornoApi).toMatchObject({ tpAmb: 1, alertaAmbiente: true });
      expect(d.tpAmb).toBe(1);
      expect((await eventos(id)).map((e) => e[1])).toEqual(['NFE_EMISSAO_INICIADA', 'NFE_ALERTA_AMBIENTE_PRODUCAO']);
      expect(logsEdge).toMatch(/ALERTA documento=[0-9a-f-]{36} tpAmb=1/);

      // Etapa 9: com a divergência registrada, nenhuma emissão nova sai.
      const outra = await criarVenda(banco.db);
      const prep2 = await prepararNfeServico(ctx(gatewayEdge()), outra.vendaId);
      const r2 = await emitirNfeHomologacaoServico(ctx(gatewayEdge()), outra.vendaId, prep2.success ? prep2.data.payloadHash! : '');
      expect(r2).toMatchObject({ success: false, codigo: 'AMBIENTE_DIVERGENTE' });
      expect(mock.chamadas).toHaveLength(1);

      // Só neste banco de teste: desfaz a divergência para os próximos casos
      // (por fora dos gatilhos — em produção isso exige análise humana).
      await banco.sql.begin(async (tx) => {
        await tx`set local session_replication_role = replica`;
        await tx`update nfe_documentos set tp_amb = null where id = ${id}`;
      });
    });

    it('17b. 6D.10 — tpAmb ausente no 202: "não informado", SEM alerta de produção', async () => {
      mock.reinicia('202_sem_tpamb');
      const { vendaId } = await criarVenda(banco.db);
      const prep = await prepararNfeServico(ctx(gatewayEdge()), vendaId);
      const r = await emitirNfeHomologacaoServico(ctx(gatewayEdge()), vendaId, prep.success ? prep.data.payloadHash! : '');
      const codigos = r.success ? r.data.avisos.map((a) => a.codigo) : [];
      expect(codigos).toContain('AMBIENTE_NAO_INFORMADO');
      expect(codigos).not.toContain('ALERTA_AMBIENTE_PRODUCAO');
      const id = r.success ? r.data.documento.id : '';
      const d = await linha(id);
      expect(d.invoiceId).toBeTruthy();
      expect(d.retornoApi).toMatchObject({ tpAmb: null, alertaAmbiente: false });
      expect(d.tpAmb).toBeNull();
      expect((await eventos(id)).map((e) => e[1])).toEqual(['NFE_EMISSAO_INICIADA', 'NFE_ENVIO_ACEITO']);
    });

    it('27. 202 sem invoiceId → incerto, sem retry', async () => {
      mock.reinicia('202_sem_invoice');
      const { doc } = await documentoReivindicado();
      expect(await chamaEdge({ documentoId: doc.id })).toMatchObject({ corpo: { tipo: 'incerta', motivo: 'resposta_inesperada' } });
      expect(await linha(doc.id)).toMatchObject({ status: 'submitting', envioIncerto: true, invoiceId: null, envioProcessandoEm: null });
      expect(mock.chamadas).toHaveLength(1);
    });

    it('resposta duplicada: invoiceId que já pertence a outro documento → incerto, sem sobrescrever', async () => {
      mock.reinicia('202_invoice_fixo');
      const a = await documentoReivindicado();
      const b = await documentoReivindicado();
      expect((await chamaEdge({ documentoId: a.doc.id })).corpo).toMatchObject({ tipo: 'aceita', invoiceId: INVOICE_FIXO });
      expect((await chamaEdge({ documentoId: b.doc.id })).corpo).toMatchObject({ tipo: 'incerta' });
      expect(await linha(a.doc.id)).toMatchObject({ invoiceId: INVOICE_FIXO, status: 'queued' });
      const db2 = await linha(b.doc.id);
      expect(db2).toMatchObject({ invoiceId: null, status: 'submitting', envioIncerto: true, envioProcessandoEm: null });
      expect(db2.erroDetalhes).toMatchObject({ motivo: 'invoice_repetido', invoiceId: INVOICE_FIXO });
    });
  });

  // ── Erros ──────────────────────────────────────────────────────────────────
  describe('erros da Notaas', () => {
    const casos: Array<[CenarioNotaas, string, Record<string, unknown>]> = [
      ['400', 'rejeitada', { status: 'error', envioIncerto: false }],
      ['401', 'recusada', { status: 'error', envioIncerto: false }],
      ['403', 'recusada', { status: 'error', envioIncerto: false }],
      ['422', 'rejeitada', { status: 'error', envioIncerto: false }],
      ['429', 'recusada', { status: 'error', envioIncerto: false }],
      ['500', 'incerta', { status: 'submitting', envioIncerto: true }],
      ['503', 'incerta', { status: 'submitting', envioIncerto: true }],
      ['timeout', 'incerta', { status: 'submitting', envioIncerto: true }],
      ['json_invalido', 'incerta', { status: 'submitting', envioIncerto: true }],
    ];
    for (const [cenario, tipo, estado] of casos) {
      it(`18–26. ${cenario} → ${tipo}; uma única chamada; auditoria única`, async () => {
        mock.reinicia(cenario);
        const { vendaId } = await criarVenda(banco.db);
        const prep = await prepararNfeServico(ctx(gatewayEdge()), vendaId);
        const hash = prep.success ? prep.data.payloadHash! : '';
        const r = await emitirNfeHomologacaoServico(ctx(gatewayEdge()), vendaId, hash);
        expect(r.success).toBe(true);
        const id = r.success ? r.data.documento.id : '';
        const d = await linha(id);
        expect(d).toMatchObject({ ...estado, invoiceId: null, envioProcessandoEm: null });
        expect(mock.chamadas).toHaveLength(1);
        const ev = (await eventos(id)).map((e) => e[1]);
        expect(ev).toEqual(['NFE_EMISSAO_INICIADA', tipo === 'incerta' ? 'NFE_ENVIO_INCERTO' : 'NFE_ERRO']);
        const json = JSON.stringify({ d, ev: await auditoriaDe(id) });
        expect(json).not.toContain(API_KEY); // o mock ecoa a chave no 401
        if (cenario === '429') {
          expect(d.erroDetalhes).toMatchObject({ httpStatus: 429, retryAfterSegundos: 37 });
          expect(r.success && r.data.avisos.map((a) => a.codigo)).toContain('LIMITE_REQUISICOES');
        }
        if (cenario === '400') expect(d.erroDetalhes).toMatchObject({ origem: 'notaas', codigo: 'PAYLOAD_INVALID', campos: ['items[0].ncm'] });
        if (cenario === '422') expect(d.erroDetalhes).toMatchObject({ codigo: 'CERT_MISSING' });
        if (cenario === 'timeout') expect(d.erroDetalhes).toMatchObject({ tipo: 'incerta', motivo: 'timeout' });

        // 28/29. nenhuma repetição: novo clique, chamada direta e reenvio não chamam a Notaas de novo
        if (tipo === 'incerta') {
          expect(await emitirNfeHomologacaoServico(ctx(gatewayEdge()), vendaId, hash)).toMatchObject({ success: true, data: { resultado: 'JA_EXISTIA' } });
          expect(await chamaEdge({ documentoId: id })).toMatchObject({ status: 409, corpo: { motivo: 'envio_incerto' } });
          expect(await reenviarNfeAposErroServico(ctx(gatewayEdge()), id, 'tentar', await hashAtualDoDocumento(banco.db, id))).toMatchObject({ success: false, codigo: 'ESTADO_NAO_PERMITE' });
          await esperar(300);
          expect(mock.chamadas).toHaveLength(1);
        }
      });
    }

    it('erro definitivo libera reenvio explícito: t2 via Edge, t1 intacta', async () => {
      mock.reinicia('400');
      const { vendaId } = await criarVenda(banco.db);
      const prep = await prepararNfeServico(ctx(gatewayEdge()), vendaId);
      const r = await emitirNfeHomologacaoServico(ctx(gatewayEdge()), vendaId, prep.success ? prep.data.payloadHash! : '');
      const t1 = r.success ? r.data.documento : null;
      const t1Antes = await linha(t1!.id);
      mock.cenario = '202';
      const r2 = await reenviarNfeAposErroServico(ctx(gatewayEdge()), t1!.id, 'NCM corrigido', await hashAtualDoDocumento(banco.db, t1!.id));
      expect(r2).toMatchObject({ success: true, data: { resultado: 'NOVA_TENTATIVA', novaTentativa: { tentativa: 2, status: 'queued' } } });
      expect(await linha(t1!.id)).toEqual(t1Antes);
      expect(mock.chamadas).toHaveLength(2);
    });
  });

  // ── Concorrência e duplicidade ─────────────────────────────────────────────
  describe('concorrência', () => {
    it('30/32. 12 emissões simultâneas pelo Next → 1 documento, 1 chamada à Notaas, 1 invoiceId', async () => {
      mock.atrasoMs = 200;
      const { vendaId } = await criarVenda(banco.db);
      const prep = await prepararNfeServico(ctx(gatewayEdge()), vendaId);
      const hash = prep.success ? prep.data.payloadHash! : '';
      const rs = await Promise.all(Array.from({ length: 12 }, () => emitirNfeHomologacaoServico(ctx(gatewayEdge()), vendaId, hash)));
      expect(rs.every((r) => r.success)).toBe(true);
      expect(rs.filter((r) => r.success && r.data.resultado === 'ENVIADO')).toHaveLength(1);
      const docs = await banco.db.select().from(nfeDocumentos).where(eq(nfeDocumentos.origemId, vendaId));
      expect(docs).toHaveLength(1);
      expect(docs[0].invoiceId).toBeTruthy();
      expect(mock.chamadas).toHaveLength(1);
    });

    it('31. 8 chamadas diretas simultâneas à Edge para o mesmo documento → 1 envio', async () => {
      mock.atrasoMs = 200;
      const { doc } = await documentoReivindicado();
      const rs = await Promise.all(Array.from({ length: 8 }, () => chamaEdge({ documentoId: doc.id })));
      expect(rs.filter((r) => r.corpo.tipo === 'aceita')).toHaveLength(1);
      expect(rs.filter((r) => r.status === 409 && r.corpo.tipo === 'ignorada')).toHaveLength(7);
      expect(mock.chamadas).toHaveLength(1);
      expect((await linha(doc.id)).status).toBe('queued');
    });
  });

  // ── Next cai depois do 202 ─────────────────────────────────────────────────
  describe('34. Next cai depois do 202', () => {
    it('conexão do Next cortada enquanto a Notaas responde: invoiceId persiste, nada é reenviado', async () => {
      const { doc, vendaId, hash } = await documentoReivindicado();
      const controle = new AbortController();
      mock.atrasoMs = 300;
      mock.aoReceber = () => controle.abort(); // o "Next" some assim que a Notaas recebe
      await expect(chamaEdge({ documentoId: doc.id }, undefined, { signal: controle.signal })).rejects.toThrow();
      let d = await linha(doc.id);
      for (let i = 0; i < 50 && !d.invoiceId; i++) {
        await esperar(100);
        d = await linha(doc.id);
      }
      expect(d).toMatchObject({ status: 'queued', envioIncerto: false, envioProcessandoEm: null });
      expect(d.invoiceId).toMatch(/^00000000-0000-4000-9000-/);
      // o Next volta: novo clique, chamada direta — nenhuma segunda emissão
      expect(await emitirNfeHomologacaoServico(ctx(gatewayEdge()), vendaId, hash)).toMatchObject({ success: true, data: { resultado: 'JA_EXISTIA', documento: { invoiceId: d.invoiceId } } });
      expect((await chamaEdge({ documentoId: doc.id })).status).toBe(409);
      expect(mock.chamadas).toHaveLength(1);
    });

    it('Next recebe o 202 e cai antes de processar: o serviço não perde nem duplica', async () => {
      const edgeQueCai: GatewayNfe = {
        modo: 'edge',
        async emitir(p) { await gatewayEdge().emitir(p); throw new Error('processo do Next caiu'); },
        async consultarStatus() { return { tipo: 'falha', motivo: 'recusada', mensagem: 'x' }; },
        // 6D.10: a prontidão é a da Edge real (Deno)
        async verificarEmissao() { return gatewayEdge().verificarEmissao!(); },
      };
      const { vendaId } = await criarVenda(banco.db);
      const prep = await prepararNfeServico(ctx(edgeQueCai), vendaId);
      const r = await emitirNfeHomologacaoServico(ctx(edgeQueCai), vendaId, prep.success ? prep.data.payloadHash! : '');
      expect(r).toMatchObject({ success: true, data: { documento: { status: 'queued', envioIncerto: false } } });
      const id = r.success ? r.data.documento.id : '';
      expect(await linha(id)).toMatchObject({ status: 'queued', envioIncerto: false, envioProcessandoEm: null });
      expect((await eventos(id)).map((e) => e[1])).toEqual(['NFE_EMISSAO_INICIADA', 'NFE_ENVIO_ACEITO']);
      expect(mock.chamadas).toHaveLength(1);
    });
  });

  // ── E4.1.1: trava de processamento ≠ envio incerto ─────────────────────────
  describe('E4.1.1 — envio_processando_em separado de envio_incerto', () => {
    /** Promessa resolvida quando a chamada chega ao mock da Notaas. */
    const chegadaNaNotaas = () => new Promise<void>((r) => { mock.aoReceber = () => r(); });
    const acao = (id: string) => auditoriaDe(id).then((as) => as.map((a) => (a.dadosNovos as { evento: string }).evento));

    it('A. 10 chamadas diretas simultâneas: 1 adquire, 1 chamada à Notaas, 9 × 409', async () => {
      mock.atrasoMs = 300;
      const { doc } = await documentoReivindicado();
      const rs = await Promise.all(Array.from({ length: 10 }, () => chamaEdge({ documentoId: doc.id })));
      expect(rs.filter((r) => r.corpo.tipo === 'aceita')).toHaveLength(1);
      const perdedores = rs.filter((r) => r.corpo.tipo !== 'aceita');
      expect(perdedores).toHaveLength(9);
      for (const p of perdedores) {
        expect(p.status).toBe(409);
        expect(['em_processamento', 'ja_processado']).toContain(p.corpo.motivo);
      }
      expect(perdedores.some((p) => p.corpo.motivo === 'em_processamento')).toBe(true);
      expect(mock.chamadas).toHaveLength(1);
      expect(await linha(doc.id)).toMatchObject({ status: 'queued', envioIncerto: false, envioProcessandoEm: null });
      expect((await acao(doc.id)).filter((e) => e === 'NFE_ENVIO_ACEITO')).toHaveLength(1);
    });

    it('B. durante a chamada lenta: marcador ativo e envio_incerto = false', async () => {
      mock.atrasoMs = 1000;
      const { doc, vendaId, hash } = await documentoReivindicado();
      const chegou = chegadaNaNotaas();
      const emCurso = chamaEdge({ documentoId: doc.id });
      await chegou;

      const durante = await linha(doc.id);
      expect(durante).toMatchObject({ status: 'submitting', invoiceId: null, envioIncerto: false, erroDetalhes: null });
      expect(durante.envioProcessandoEm).toBeInstanceOf(Date);
      expect(durante.envioProcessandoEm!.getTime()).toBeGreaterThanOrEqual(durante.envioIniciadoEm!.getTime());
      // enquanto isso, ninguém mais envia nem marca incerto
      expect(await chamaEdge({ documentoId: doc.id })).toMatchObject({ status: 409, corpo: { motivo: 'em_processamento' } });
      const clique = await emitirNfeHomologacaoServico(ctx(gatewayEdge()), vendaId, hash);
      expect(clique).toMatchObject({ success: true, data: { resultado: 'JA_EXISTIA', documento: { envioIncerto: false } } });
      expect(await linha(doc.id)).toMatchObject({ envioIncerto: false, envioProcessandoEm: durante.envioProcessandoEm });

      expect(await emCurso).toMatchObject({ status: 200, corpo: { tipo: 'aceita' } });
      expect(await linha(doc.id)).toMatchObject({ status: 'queued', envioIncerto: false, envioProcessandoEm: null });
      expect(mock.chamadas).toHaveLength(1);
    });

    it('C. 202: invoiceId gravado antes da resposta, queued, processamento encerrado', async () => {
      const { doc } = await documentoReivindicado();
      const r = await chamaEdge({ documentoId: doc.id });
      const d = await linha(doc.id); // lido logo após a resposta, sem nenhum código do Next no meio
      expect(r.corpo).toMatchObject({ tipo: 'aceita' });
      expect(d).toMatchObject({ status: 'queued', invoiceId: r.corpo.invoiceId, envioIncerto: false, envioProcessandoEm: null });
      expect(await acao(doc.id)).toEqual(['NFE_EMISSAO_INICIADA', 'NFE_ENVIO_ACEITO']);
      expect(mock.chamadas).toHaveLength(1);
    });

    it('D. timeout: em andamento não é incerto; depois vira incerto, bloqueado, sem retry', async () => {
      mock.reinicia('timeout');
      const { doc } = await documentoReivindicado();
      const chegou = chegadaNaNotaas();
      const emCurso = chamaEdge({ documentoId: doc.id });
      await chegou;
      const durante = await linha(doc.id);
      expect(durante).toMatchObject({ envioIncerto: false });
      expect(durante.envioProcessandoEm).not.toBeNull();

      expect(await emCurso).toMatchObject({ corpo: { tipo: 'incerta', motivo: 'timeout' } });
      const d = await linha(doc.id);
      expect(d).toMatchObject({ status: 'submitting', invoiceId: null, envioIncerto: true, envioProcessandoEm: null });
      expect(d.erroDetalhes).toMatchObject({ tipo: 'incerta', motivo: 'timeout' });
      expect(await chamaEdge({ documentoId: doc.id })).toMatchObject({ status: 409, corpo: { motivo: 'envio_incerto' } });
      await esperar(2000); // mais que o timeout da Edge: nenhuma repetição tardia
      expect(mock.chamadas).toHaveLength(1);
    });

    for (const cenario of ['500', '503'] as const) {
      it(`E. ${cenario}: incerto, uma chamada, sem retry`, async () => {
        mock.reinicia(cenario);
        const { doc } = await documentoReivindicado();
        expect(await chamaEdge({ documentoId: doc.id })).toMatchObject({ corpo: { tipo: 'incerta', motivo: 'erro_servidor' } });
        expect(await linha(doc.id)).toMatchObject({ status: 'submitting', envioIncerto: true, envioProcessandoEm: null, invoiceId: null });
        expect(await chamaEdge({ documentoId: doc.id })).toMatchObject({ status: 409, corpo: { motivo: 'envio_incerto' } });
        await esperar(300);
        expect(mock.chamadas).toHaveLength(1);
        expect(await acao(doc.id)).toEqual(['NFE_EMISSAO_INICIADA', 'NFE_ENVIO_INCERTO']);
      });
    }

    for (const cenario of ['400', '422'] as const) {
      it(`F. ${cenario}: error, não incerto, processamento encerrado`, async () => {
        mock.reinicia(cenario);
        const { doc } = await documentoReivindicado();
        expect(await chamaEdge({ documentoId: doc.id })).toMatchObject({ corpo: { tipo: 'rejeitada' } });
        expect(await linha(doc.id)).toMatchObject({ status: 'error', envioIncerto: false, envioProcessandoEm: null, invoiceId: null });
        expect(await chamaEdge({ documentoId: doc.id })).toMatchObject({ status: 409, corpo: { motivo: 'ja_processado' } });
        expect(mock.chamadas).toHaveLength(1);
        expect(await acao(doc.id)).toEqual(['NFE_EMISSAO_INICIADA', 'NFE_ERRO']);
      });
    }

    it('G. Edge cai depois de adquirir: marcador fica, nada é reenviado nem dado como falho', async () => {
      const outra = await subirEdge();
      try {
        mock.atrasoMs = 500;
        mock.aoReceber = () => outra.processo.kill(); // a execução morre com a chamada já na Notaas
        const { vendaId } = await criarVenda(banco.db);
        const gOutra = () => criarGatewayEdge({ urlFuncoes: outra.url, segredo: SEGREDO, timeoutMs: 15_000 });
        const prep = await prepararNfeServico(ctx(gOutra()), vendaId);
        const hash = prep.success ? prep.data.payloadHash! : '';
        // O "Next" perde a conexão com a Edge (incerta), mas NÃO pinta o
        // documento de incerto: a trava da Edge continua sendo a verdade.
        const r = await emitirNfeHomologacaoServico(ctx(gOutra()), vendaId, hash);
        expect(r).toMatchObject({ success: true, data: { resultado: 'ENVIADO' } });
        expect(r.success && r.data.avisos.map((a) => a.codigo)).toEqual(['ENVIO_SEM_CONFIRMACAO']);
        const id = r.success ? r.data.documento.id : '';
        const abandonado = await linha(id);
        expect(abandonado).toMatchObject({ status: 'submitting', invoiceId: null, envioIncerto: false, erroDetalhes: null });
        expect(abandonado.envioProcessandoEm).not.toBeNull();
        expect(await acao(id)).toEqual(['NFE_EMISSAO_INICIADA']);

        mock.aoReceber = null;
        // nova chamada direta à Edge viva: não envia, não limpa, não decide
        expect(await chamaEdge({ documentoId: id })).toMatchObject({ status: 409, corpo: { tipo: 'ignorada', motivo: 'em_processamento' } });
        expect(await emitirNfeHomologacaoServico(ctx(gatewayEdge()), vendaId, hash)).toMatchObject({ success: true, data: { resultado: 'JA_EXISTIA' } });
        expect(await reenviarNfeAposErroServico(ctx(gatewayEdge()), id, 'tentar', await hashAtualDoDocumento(banco.db, id))).toMatchObject({ success: false, codigo: 'ESTADO_NAO_PERMITE' });
        expect(await linha(id)).toEqual(abandonado);

        // sem lease: nem 30 dias depois o marcador libera o envio
        await banco.sql.begin(async (tx) => {
          await tx`set local session_replication_role = replica`;
          await tx`update nfe_documentos set envio_processando_em = now() - interval '30 days' where id = ${id}`;
        });
        expect(await chamaEdge({ documentoId: id })).toMatchObject({ status: 409, corpo: { motivo: 'em_processamento' } });
        // e ninguém o libera "a seco"
        await expect(banco.sql`update nfe_documentos set envio_processando_em = null where id = ${id}`).rejects.toThrow(/só é liberado com resultado/);

        await esperar(800);
        expect(mock.chamadas).toHaveLength(1);
        expect(logsEdge).toContain(`documento=${id} ignorado=em_processamento`);
      } finally {
        outra.processo.kill();
      }
    });

    it('H. Edge não conseguiu gravar o 202: a reserva do Next grava o invoiceId e libera o marcador', async () => {
      const invoiceId = '00000000-0000-4000-9000-00000000e411';
      const edgeSemBanco: GatewayNfe = {
        modo: 'edge',
        async emitir({ documentoId }) {
          // simula a Edge: adquiriu, a Notaas aceitou, a escrita no banco falhou
          await banco.sql`update nfe_documentos set envio_processando_em = now() where id = ${documentoId}`;
          return { tipo: 'aceita', invoiceId, status: 'queued', tpAmb: 2, criadaEm: null };
        },
        async consultarStatus() { return { tipo: 'falha', motivo: 'recusada', mensagem: 'x' }; },
        // 6D.10: dublê da Edge também responde à nfe-prontidao (emissão habilitada)
        async verificarEmissao() { return { tipo: 'prontidao', emissaoHabilitada: true, producaoHabilitada: false, conferenciaAmbienteNotaas: false }; },
      };
      const { vendaId } = await criarVenda(banco.db);
      const prep = await prepararNfeServico(ctx(edgeSemBanco), vendaId);
      const r = await emitirNfeHomologacaoServico(ctx(edgeSemBanco), vendaId, prep.success ? prep.data.payloadHash! : '');
      const id = r.success ? r.data.documento.id : '';
      expect(await linha(id)).toMatchObject({ status: 'queued', invoiceId, envioIncerto: false, envioProcessandoEm: null });
      expect(await acao(id)).toEqual(['NFE_EMISSAO_INICIADA', 'NFE_ENVIO_ACEITO']);
    });
  });

  // ── Efeitos, auditoria e logs ──────────────────────────────────────────────
  // ── 6D.7: o Drizzle reparseia jsonb-string na leitura e esconde a dupla
  // codificação; por isso a conferência é no SQL (jsonb_typeof e caminhos).
  describe('6D.7 — persistência estruturada como objeto jsonb', () => {
    const tiposDoc = async (id: string) => (await banco.sql<{ rt: string | null; et: string | null }[]>`
      select jsonb_typeof(retorno_api) rt, jsonb_typeof(erro_detalhes) et from nfe_documentos where id = ${id}`)[0];
    const auditoriaSql = (id: string) => banco.sql<{ tn: string | null; ta: string | null; evento: string | null; antes: string | null }[]>`
      select jsonb_typeof(dados_novos) tn, jsonb_typeof(dados_antigos) ta, dados_novos->>'evento' evento, dados_antigos->>'status' antes
        from audit_logs where registro_id = ${id} and user_agent = 'supabase-edge/nfe-emitir'`;

    it('202: retorno_api é objeto consultável por caminho; erro_detalhes fica NULL; auditoria da Edge é objeto', async () => {
      const { doc } = await documentoReivindicado();
      expect((await chamaEdge({ documentoId: doc.id })).corpo).toMatchObject({ tipo: 'aceita' });
      expect(await tiposDoc(doc.id)).toEqual({ rt: 'object', et: null });
      const [r] = await banco.sql<{ tipo: string; tpamb: string; tptipo: string; alerta: boolean; enull: boolean }[]>`
        select retorno_api->>'tipo' tipo, retorno_api->>'tpAmb' tpamb, jsonb_typeof(retorno_api->'tpAmb') tptipo,
               (retorno_api->>'alertaAmbiente')::boolean alerta, erro_detalhes is null enull
          from nfe_documentos where id = ${doc.id}`;
      expect(r).toEqual({ tipo: 'aceita', tpamb: '2', tptipo: 'number', alerta: false, enull: true });
      expect(await auditoriaSql(doc.id)).toEqual([{ tn: 'object', ta: 'object', evento: 'NFE_ENVIO_ACEITO', antes: 'submitting' }]);
    });

    it('400: erro_detalhes é objeto, campos é array, textos seguem string; retorno_api fica NULL', async () => {
      mock.reinicia('400');
      const { doc } = await documentoReivindicado();
      expect((await chamaEdge({ documentoId: doc.id })).corpo).toMatchObject({ tipo: 'rejeitada' });
      expect(await tiposDoc(doc.id)).toEqual({ rt: null, et: 'object' });
      const [r] = await banco.sql<{ codigo: string; codtipo: string; campos: string; campo0: string }[]>`
        select erro_detalhes->>'codigo' codigo, jsonb_typeof(erro_detalhes->'codigo') codtipo,
               jsonb_typeof(erro_detalhes->'campos') campos, erro_detalhes->'campos'->>0 campo0
          from nfe_documentos where id = ${doc.id}`;
      expect(r).toEqual({ codigo: 'PAYLOAD_INVALID', codtipo: 'string', campos: 'array', campo0: 'items[0].ncm' });
      expect(await auditoriaSql(doc.id)).toEqual([{ tn: 'object', ta: 'object', evento: 'NFE_ERRO', antes: 'submitting' }]);
    });

    it('202 depois que o documento mudou: auditoria NFE_CONCILIACAO_NECESSARIA é objeto', async () => {
      const { doc } = await documentoReivindicado();
      mock.atrasoMs = 800;
      const chegou = new Promise<void>((r) => { mock.aoReceber = () => r(); });
      const pedido = chamaEdge({ documentoId: doc.id });
      await chegou;
      // enquanto a Notaas "responde", o marcador de processamento deixa de ser o deste pedido
      // (banco descartável; triggers suspensas só para simular a corrida)
      await banco.sql.begin(async (tx) => {
        await tx`set local session_replication_role = replica`;
        await tx`update nfe_documentos set envio_processando_em = envio_processando_em + interval '1 second' where id = ${doc.id}`;
      });
      await pedido;
      expect((await linha(doc.id)).invoiceId).toBeNull();
      expect(await auditoriaSql(doc.id)).toEqual([{ tn: 'object', ta: null, evento: 'NFE_CONCILIACAO_NECESSARIA', antes: null }]);
      const [m] = await banco.sql<{ motivo: string; tentativa: string }[]>`
        select dados_novos->>'motivo' motivo, jsonb_typeof(dados_novos->'tentativa') tentativa
          from audit_logs where registro_id = ${doc.id} and user_agent = 'supabase-edge/nfe-emitir'`;
      expect(m).toEqual({ motivo: 'invoice_sem_documento_aguardando', tentativa: 'number' });
      expect(mock.chamadas).toHaveLength(1);
    });
  });

  describe('efeitos, auditoria e logs', () => {
    it('6D.7: nada que a Edge gravou nesta suíte ficou como string JSON dentro de jsonb', async () => {
      const [n] = await banco.sql<{ audit: number; audit_str: number; doc_str: number; doc_obj: number }[]>`
        select (select count(*)::int from audit_logs where user_agent = 'supabase-edge/nfe-emitir') audit,
               (select count(*)::int from audit_logs where user_agent = 'supabase-edge/nfe-emitir'
                  and (jsonb_typeof(dados_novos) is distinct from 'object' or coalesce(jsonb_typeof(dados_antigos), 'object') <> 'object')) audit_str,
               (select count(*)::int from nfe_documentos where jsonb_typeof(retorno_api) = 'string' or jsonb_typeof(erro_detalhes) = 'string') doc_str,
               (select count(*)::int from nfe_documentos where jsonb_typeof(retorno_api) = 'object' or jsonb_typeof(erro_detalhes) = 'object') doc_obj`;
      expect(n.audit).toBeGreaterThan(20);
      expect(n.doc_obj).toBeGreaterThan(10);
      expect(n).toMatchObject({ audit_str: 0, doc_str: 0 });
    });

    it('39–41. nenhuma venda mudou, estoque intacto, nenhuma conta a receber', async () => {
      const vs = await banco.db.select({ status: vendas.status, fat: vendas.dataFaturamento }).from(vendas);
      expect(vs.length).toBeGreaterThan(10);
      expect(vs.every((v) => v.status === 'APROVADA' && v.fat === null)).toBe(true);
      const ps = await banco.db.select({ e: produtos.estoqueAtual }).from(produtos);
      expect(ps.every((p) => p.e === '10.000')).toBe(true);
      const [{ n }] = await banco.db.select({ n: dsql<number>`count(*)::int` }).from(schema.contasReceber);
      expect(n).toBe(0);
    });

    it('38. toda auditoria usa INSERT/UPDATE (a CHECK do banco está ativa) e nunca payload/snapshot/segredo', async () => {
      const linhas = await banco.db.select().from(auditLogs).where(eq(auditLogs.tabela, 'nfe_documentos'));
      expect(linhas.length).toBeGreaterThan(20);
      expect(new Set(linhas.map((l) => l.acao))).toEqual(new Set(['INSERT', 'UPDATE']));
      const json = JSON.stringify(linhas);
      for (const proibido of [SEGREDO, API_KEY, 'payload_envio', '"snapshot"', '"items"', CNPJ_CLIENTE_TESTE, 'NOTEBOOK', 'naturezaOperacao']) {
        expect(json).not.toContain(proibido);
      }
    });

    it('36/37. logs da Edge: sem segredo, sem API key, sem payload', async () => {
      expect(logsEdge).toContain('[nfe-emitir] documento=');
      for (const proibido of [SEGREDO, API_KEY, 'ntaas_teste', 'x-api-key', 'x-fiscal-secret', '"items"', 'naturezaOperacao', CNPJ_CLIENTE_TESTE, 'NOTEBOOK', 'CLIENTE TESTE', 'postgres://']) {
        expect(logsEdge).not.toContain(proibido);
      }
    });
  });
});

// ── 35. Hash: Node (E2) × Deno (Edge), processos diferentes ───────────────────
describe.skipIf(DENO === '')('35. SHA-256 canônico idêntico no Node e no Deno', () => {
  it('mesmo texto canônico e mesmo hash para os mesmos payloads', () => {
    const payloads = [
      { b: 1, a: { d: [2, { z: 1, x: 0 }], c: 'x' } },
      {
        modelo: 55, naturezaOperacao: 'VENDA DE MERCADORIA', infCpl: 'VENDA Nº 7',
        dest: { cnpj: '11222333000181', nome: 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL', indicadorIE: 1, endereco: { codigoMunicipio: 3106200, uf: 'MG' } },
        items: [{ codigo: '21', valorUnitario: 600, valorTotal: 1200, quantidade: 2.5, desconto: 0.33 }, { valorTotal: 123.45 }],
        pagamentos: [{ tipoPagamento: '15', valor: 1480 }],
      },
      { emoji: '💻 ção "aspas" \n\t', neg: -0, grande: 1e21, pequeno: 1e-7, lista: [], vazio: {}, n: null, t: true, f: false },
      { Zeta: 1, alfa: 2, Álvaro: 3, _x: 4, '10': 5, '9': 6 },
    ];
    const r = spawnSync(DENO, ['run', '--no-lock', '--node-modules-dir=none', 'supabase/functions/_testes/hash-canonico.ts'], {
      cwd: RAIZ, input: JSON.stringify(payloads), encoding: 'utf8', env: envMinimo({ NO_COLOR: '1' }),
    });
    expect(r.status, r.stderr).toBe(0);
    const deno = JSON.parse(r.stdout) as Array<{ texto: string; hash: string }>;
    payloads.forEach((p, i) => {
      const texto = jsonCanonico(p);
      expect(deno[i].texto).toBe(texto);
      expect(deno[i].hash).toBe(createHash('sha256').update(texto, 'utf8').digest('hex'));
    });
  });
});
