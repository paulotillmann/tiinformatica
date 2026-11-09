// @vitest-environment node
//
// Etapa 9 — PRODUÇÃO pela cadeia real: serviço (Next) → gateway edge → Edges
// REAIS (Deno) → mock da Notaas em 127.0.0.1 → Postgres descartável com
// todas as migrations (inclusive 0019/0020). Duas Edges sobem: uma COM a
// trava NFE_PRODUCAO_AUTORIZADA e o token de organização, outra SEM nada.
// Prova:
//   - sem a trava em QUALQUER um dos lados (Worker ou Edges), nada é criado
//     nem enviado; a Edge recusa sozinha mesmo se o Next deixar passar;
//   - com as travas, só com a confirmação explícita do ambiente;
//   - emitida: documento de produção, nome REAL do destinatário, tpAmb 1,
//     configuração validada para produção, XML e DANFE (sem marca de
//     homologação);
//   - a conferência do ambiente na Notaas (Org API) barra o envio quando o
//     projeto está em homologação ou não responde;
//   - cancelamento de produção exige a trava dos dois lados; o XML do evento é
//     guardado uma vez, conferido, e servido do banco depois.
//
// Exige NFE_TEST_DATABASE_URL (Postgres local) e NFE_DENO_BIN; sem eles, é pulado.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { nfeDocumentos } from '@/db/schema/fiscal';
import {
  consultarStatusNfeServico,
  emitirNfeHomologacaoServico,
  prepararNfeServico,
  type ContextoNfe,
} from '@/lib/fiscal/nfe-servico';
import { cancelarNfeServico } from '@/lib/fiscal/nfe-cancelamento';
import { criarGatewayEdge } from '@/lib/fiscal/nfe-gateway-edge';
import type { GatewayNfe } from '@/lib/fiscal/nfe-gateway';
import { obterArquivoNfeServico } from '@/lib/fiscal/nfe-arquivos';
import { NOME_DESTINATARIO_HOMOLOGACAO } from '@/lib/fiscal/nfe-payload';
import { criarBancoDescartavel, temBancoDescartavel, type BancoDescartavel } from '../helpers/banco-descartavel';
import { ATOR_TESTE, REGRAS_TESTE, criarVenda, seedFiscal } from '../helpers/fixture-venda';
import { iniciarNotaasMock, PROJETO_ID, type NotaasMock } from '../helpers/notaas-mock';
import { instalaBloqueioRedeExterna } from '../helpers/rede-local';
import { DENO, subirEdgeLocal, type EdgeLocal } from '../helpers/edge-local';

const habilitado = temBancoDescartavel && DENO !== '';
const SEGREDO = `teste-interno-${randomBytes(16).toString('hex')}`;
const API_KEY = `ntaas_teste_${randomBytes(12).toString('hex')}`;
const ORG_TOKEN = `ntaas_org_teste_${randomBytes(12).toString('hex')}`;
const MOTIVO = 'Venda desfeita a pedido do cliente (teste local)';

describe.skipIf(!habilitado)('Etapa 9 — produção (Edges reais + mock local)', { timeout: 120_000 }, () => {
  let banco: BancoDescartavel;
  let mock: NotaasMock;
  let edgeCom: EdgeLocal;
  let edgeSem: EdgeLocal;
  let desfazTrava: () => void;

  const gw = (e: EdgeLocal) => criarGatewayEdge({ urlFuncoes: e.url, segredo: SEGREDO, timeoutMs: 15_000, timeoutConsultaMs: 15_000, timeoutCancelamentoMs: 15_000 });
  const ctx = (gateway: GatewayNfe = gw(edgeCom), op: { producao?: boolean; cancelamento?: boolean } = {}): ContextoNfe => ({
    db: banco.db, gateway, ator: ATOR_TESTE, regras: REGRAS_TESTE, emissaoAutorizada: true,
    cancelamentoAutorizado: op.cancelamento ?? true, producaoAutorizada: op.producao ?? true,
  });
  const linha = async (id: string) => (await banco.db.select().from(nfeDocumentos).where(eq(nfeDocumentos.id, id)))[0];
  const docsDaVenda = (vendaId: string) => banco.db.select().from(nfeDocumentos).where(eq(nfeDocumentos.origemId, vendaId));
  const hash = async (vendaId: string, c = ctx()) => {
    const p = await prepararNfeServico(c, vendaId);
    if (!p.success || !p.data.payloadHash) throw new Error('preparação falhou');
    expect(p.data.snapshot.emitente?.ambiente).toBe('producao');
    return p.data.payloadHash;
  };

  /** NF-e de produção autorizada (dentro do prazo de cancelamento). */
  async function autorizada() {
    const { vendaId } = await criarVenda(banco.db);
    const r = await emitirNfeHomologacaoServico(ctx(), vendaId, await hash(vendaId), 'producao');
    if (!r.success) throw new Error(r.error);
    const d = await linha(r.data.documento.id);
    mock.autoriza(d.invoiceId!, new Date(Date.now() - 60_000).toISOString());
    await consultarStatusNfeServico(ctx(), d.id);
    return linha(d.id);
  }

  beforeAll(async () => {
    desfazTrava = instalaBloqueioRedeExterna();
    banco = await criarBancoDescartavel();
    await seedFiscal(banco.db, banco.sql);
    // A troca de ambiente passa pelo gatilho da 0019 (sem NF-e em andamento).
    await banco.sql`update fiscal_configuracoes set ambiente = 'producao' where ativo = true`;
    mock = await iniciarNotaasMock();
    edgeCom = await subirEdgeLocal({
      segredoInterno: SEGREDO, apiKey: API_KEY, notaasBaseUrl: mock.baseUrl, bancoUrl: banco.url,
      producaoAutorizada: 'true', org: { token: ORG_TOKEN, projetoId: PROJETO_ID },
    });
    edgeSem = await subirEdgeLocal({ segredoInterno: SEGREDO, apiKey: API_KEY, notaasBaseUrl: mock.baseUrl, bancoUrl: banco.url });
  }, 180_000);

  afterAll(async () => {
    edgeCom?.processo.kill();
    edgeSem?.processo.kill();
    await mock?.encerrar();
    await banco?.encerrar();
    desfazTrava?.();
  }, 60_000);

  beforeEach(() => {
    mock.reinicia('202');
    mock.ambienteProjeto = 1;
  });

  it('a troca para produção zerou a validação da configuração (gatilho da 0019)', async () => {
    const [cfg] = await banco.sql`select ambiente, configuracao_validada, validada_em from fiscal_configuracoes where ativo`;
    expect(cfg).toMatchObject({ ambiente: 'producao', configuracao_validada: false, validada_em: null });
  });

  it('trava das Edges ausente: o serviço recusa ANTES de criar documento; zero envio', async () => {
    const { vendaId } = await criarVenda(banco.db);
    const r = await emitirNfeHomologacaoServico(ctx(gw(edgeSem)), vendaId, await hash(vendaId), 'producao');
    expect(r).toMatchObject({ success: false, codigo: 'PRODUCAO_NAO_AUTORIZADA' });
    expect(await docsDaVenda(vendaId)).toEqual([]);
    expect(mock.chamadas).toHaveLength(0);
  });

  it('trava do Worker ausente: recusa, mesmo com as Edges liberadas', async () => {
    const { vendaId } = await criarVenda(banco.db);
    const r = await emitirNfeHomologacaoServico(ctx(gw(edgeCom), { producao: false }), vendaId, await hash(vendaId), 'producao');
    expect(r).toMatchObject({ success: false, codigo: 'PRODUCAO_NAO_AUTORIZADA' });
    expect(await docsDaVenda(vendaId)).toEqual([]);
    expect(mock.chamadas).toHaveLength(0);
  });

  it('sem a confirmação do ambiente (ou confirmando homologação): recusa, nada criado', async () => {
    const { vendaId } = await criarVenda(banco.db);
    const h = await hash(vendaId);
    for (const confirmado of [undefined, 'homologacao', 'PRODUCAO']) {
      const r = await emitirNfeHomologacaoServico(ctx(), vendaId, h, confirmado);
      expect(r).toMatchObject({ success: false, codigo: 'AMBIENTE_NAO_CONFIRMADO' });
    }
    expect(await docsDaVenda(vendaId)).toEqual([]);
    expect(mock.chamadas).toHaveLength(0);
  });

  it('a Edge recusa sozinha um documento de produção sem a trava dela (o Next deixou passar)', async () => {
    // Dublê do Next: diz que a produção está liberada e só reivindica, sem enviar.
    const reivindica: GatewayNfe = {
      modo: 'mock',
      async emitir() { return { tipo: 'ignorada', motivo: 'nao_reivindicado', mensagem: 'teste: não envia' }; },
      async consultarStatus() { return { tipo: 'falha', motivo: 'recusada', mensagem: 'teste' }; },
      async verificarEmissao() { return { tipo: 'prontidao', emissaoHabilitada: true, producaoHabilitada: true, conferenciaAmbienteNotaas: false }; },
    };
    const { vendaId } = await criarVenda(banco.db);
    const r = await emitirNfeHomologacaoServico(ctx(reivindica), vendaId, await hash(vendaId, ctx(reivindica)), 'producao');
    expect(r.success).toBe(true);
    const id = r.success ? r.data.documento.id : '';
    const resp = await fetch(`${edgeSem.url}/nfe-emitir`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-fiscal-secret': SEGREDO }, body: JSON.stringify({ documentoId: id }),
    });
    expect(await resp.json()).toMatchObject({ tipo: 'rejeitada', codigo: 'EDGE_PRODUCAO_NAO_AUTORIZADA' });
    expect(mock.chamadas).toHaveLength(0);
    expect(await linha(id)).toMatchObject({ ambiente: 'producao', status: 'error' });
  });

  it('com as travas e a confirmação: emite em produção, nome real, tpAmb 1, configuração validada; XML e DANFE sem marca de homologação', async () => {
    const { vendaId } = await criarVenda(banco.db);
    const r = await emitirNfeHomologacaoServico(ctx(), vendaId, await hash(vendaId), 'producao');
    expect(r).toMatchObject({ success: true, data: { resultado: 'ENVIADO' } });
    expect(mock.chamadas).toHaveLength(1);
    const enviado = JSON.parse(mock.chamadas[0].corpo) as { dest: { nome: string } };
    expect(enviado.dest.nome).not.toBe(NOME_DESTINATARIO_HOMOLOGACAO);
    expect(enviado.dest.nome).toBe('CLIENTE TESTE LTDA');
    // A Edge conferiu o ambiente do projeto na Notaas, com o token de organização.
    expect(mock.pedidosOrg).toEqual([{ projetoId: PROJETO_ID, token: ORG_TOKEN }]);
    const id = r.success ? r.data.documento.id : '';
    expect(await linha(id)).toMatchObject({ ambiente: 'producao', status: 'queued', tpAmb: 1 });
    const aceito = await banco.sql`select dados_novos from audit_logs where registro_id = ${id} and dados_novos->>'evento' = 'NFE_ENVIO_ACEITO'`;
    expect(aceito[0].dados_novos).toMatchObject({ ambiente: 'producao', ambiente_notaas: 'conferido', tp_amb: 1 });

    mock.autoriza(mock.ultimoInvoice(), new Date().toISOString());
    const st = await consultarStatusNfeServico(ctx(), id);
    expect(st.success && st.data.avisos.map((a) => a.codigo)).not.toContain('ALERTA_AMBIENTE_PRODUCAO');
    expect(await linha(id)).toMatchObject({ status: 'issued', tpAmb: 1 });
    const [cfg] = await banco.sql`select configuracao_validada from fiscal_configuracoes where ativo`;
    expect(cfg.configuracao_validada).toBe(true);

    const xml = await obterArquivoNfeServico({ db: banco.db, gateway: gw(edgeSem), ator: ATOR_TESTE }, id, 'xml', 'baixar');
    expect(xml.success).toBe(true);
    const danfe = await obterArquivoNfeServico({ db: banco.db, gateway: gw(edgeSem), ator: ATOR_TESTE }, id, 'danfe', 'baixar');
    expect(danfe.success).toBe(true);
    const [x] = await banco.sql`select ambiente from nfe_xml_autorizados where documento_id = ${id}`;
    expect(x.ambiente).toBe('producao');
  });

  it('Notaas em HOMOLOGAÇÃO com o documento de produção: a Edge não envia (Org API) e o documento vai para error', async () => {
    mock.ambienteProjeto = 2;
    const { vendaId } = await criarVenda(banco.db);
    const r = await emitirNfeHomologacaoServico(ctx(), vendaId, await hash(vendaId), 'producao');
    expect(r.success).toBe(true);
    const id = r.success ? r.data.documento.id : '';
    expect(await linha(id)).toMatchObject({ status: 'error', invoiceId: null });
    expect((await linha(id)).motivo).toMatch(/projeto na Notaas está em homologação/);
    expect(mock.chamadas).toHaveLength(0);
  });

  it('Org API sem resposta segura (500, sem ambiente): fail-closed, nada enviado', async () => {
    for (const cenario of ['500', 'sem_ambiente'] as const) {
      mock.reinicia('202');
      mock.ambienteProjeto = 1;
      mock.cenarioOrg = cenario;
      const { vendaId } = await criarVenda(banco.db);
      const r = await emitirNfeHomologacaoServico(ctx(), vendaId, await hash(vendaId), 'producao');
      const id = r.success ? r.data.documento.id : '';
      expect(await linha(id)).toMatchObject({ status: 'error' });
      expect((await linha(id)).motivo).toMatch(/Não foi possível conferir o ambiente/);
      expect(mock.chamadas).toHaveLength(0);
    }
  });

  it('cancelamento de produção: exige a trava dos dois lados; aceito → cancelled; XML do evento guardado uma vez e conferido', async () => {
    const d = await autorizada();
    expect(d).toMatchObject({ status: 'issued', ambiente: 'producao' });

    // Worker sem a trava de produção: recusa antes da Edge.
    expect(await cancelarNfeServico(ctx(gw(edgeCom), { producao: false }), d.id, MOTIVO, String(d.numero)))
      .toMatchObject({ success: false, codigo: 'ESTADO_NAO_PERMITE', error: expect.stringMatching(/NFE_PRODUCAO_AUTORIZADA/) });
    // Edges sem a trava: a nfe-cancelar recusa.
    expect(await cancelarNfeServico(ctx(gw(edgeSem)), d.id, MOTIVO, String(d.numero)))
      .toMatchObject({ success: false, error: expect.stringMatching(/NFE_PRODUCAO_AUTORIZADA/) });
    expect(mock.pedidosCancelamento).toHaveLength(0);

    expect(await cancelarNfeServico(ctx(), d.id, MOTIVO, String(d.numero))).toMatchObject({ success: true });
    expect(mock.pedidosCancelamento).toHaveLength(1);
    mock.muda(d.invoiceId!, 'cancelled');
    await consultarStatusNfeServico(ctx(), d.id);
    expect(await linha(d.id)).toMatchObject({ status: 'cancelled' });

    // XML que não é o cancelamento desta nota: recusado, nada gravado.
    mock.cenarioXmlEvento = 'outro_protocolo';
    const ruim = await obterArquivoNfeServico({ db: banco.db, gateway: gw(edgeSem), ator: ATOR_TESTE }, d.id, 'xml-cancelamento', 'baixar');
    expect(ruim).toMatchObject({ success: false, codigo: 'DADOS_EXTERNOS_CONFLITANTES' });
    expect(await banco.sql`select 1 from nfe_xml_eventos where documento_id = ${d.id}`).toHaveLength(0);

    mock.cenarioXmlEvento = 'normal';
    const ok = await obterArquivoNfeServico({ db: banco.db, gateway: gw(edgeSem), ator: ATOR_TESTE }, d.id, 'xml-cancelamento', 'baixar');
    expect(ok.success).toBe(true);
    if (!ok.success) return;
    expect(ok.data.nome).toBe(`${d.chaveAcesso}-procEventoNFe-cancelamento.xml`);
    expect(new TextDecoder().decode(ok.data.conteudo)).toContain('<tpEvento>110111</tpEvento>');
    const [ev] = await banco.sql`select ambiente, protocolo, sha256 from nfe_xml_eventos where documento_id = ${d.id} and tipo = 'cancelamento'`;
    expect(ev).toMatchObject({ ambiente: 'producao', protocolo: '135260000000999', sha256: ok.data.xmlSha256 });

    // Segunda vez: do banco, sem pedir à Notaas.
    const pedidos = mock.pedidosXmlEvento.length;
    const denovo = await obterArquivoNfeServico({ db: banco.db, gateway: gw(edgeSem), ator: ATOR_TESTE }, d.id, 'xml-cancelamento', 'baixar');
    expect(denovo.success && denovo.data.xmlSha256).toBe(ok.data.xmlSha256);
    expect(mock.pedidosXmlEvento.length).toBe(pedidos);
    const auditados = await banco.sql`select dados_novos->>'evento' e from audit_logs where registro_id = ${d.id} and dados_novos->>'evento' like 'NFE_XML_CANCELAMENTO%' order by created_at`;
    expect(auditados.map((a) => a.e)).toEqual(['NFE_XML_CANCELAMENTO_ARMAZENADO', 'NFE_XML_CANCELAMENTO_BAIXADO', 'NFE_XML_CANCELAMENTO_BAIXADO']);
  });

  it('XML do cancelamento: só para nota cancelada; a Edge DANFE não aceita o pedido de evento', async () => {
    const d = await autorizada();
    expect(await obterArquivoNfeServico({ db: banco.db, gateway: gw(edgeSem), ator: ATOR_TESTE }, d.id, 'xml-cancelamento', 'baixar'))
      .toMatchObject({ success: false, codigo: 'ESTADO_NAO_PERMITE' });
    const resp = await fetch(`${edgeSem.url}/nfe-danfe`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-fiscal-secret': SEGREDO },
      body: JSON.stringify({ documentoId: d.id, tipo: 'cancelamento' }),
    });
    expect(resp.status).toBe(400);
    const semSegredo = await fetch(`${edgeSem.url}/nfe-danfe`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ documentoId: d.id, tipo: 'cancelamento' }),
    });
    expect(semSegredo.status).toBe(401);
  });

  it('nfe-prontidao informa produção e conferência de ambiente só como booleanos', async () => {
    const pergunta = async (e: EdgeLocal) => (await fetch(`${e.url}/nfe-prontidao`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-fiscal-secret': SEGREDO }, body: '{}',
    })).json();
    expect(await pergunta(edgeCom)).toEqual({ tipo: 'prontidao', emissaoHabilitada: true, producaoHabilitada: true, conferenciaAmbienteNotaas: true });
    expect(await pergunta(edgeSem)).toEqual({ tipo: 'prontidao', emissaoHabilitada: true, producaoHabilitada: false, conferenciaAmbienteNotaas: false });
  });

  it('logs das Edges sem a API key, o token de organização ou o segredo interno', () => {
    for (const e of [edgeCom, edgeSem]) {
      const logs = e.logs();
      for (const segredo of [API_KEY, ORG_TOKEN, SEGREDO]) expect(logs).not.toContain(segredo);
    }
  });
});
