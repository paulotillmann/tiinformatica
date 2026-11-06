// @vitest-environment node
//
// 6E.2/6E.3 — Edge nfe-xml REAL (Deno) → mock da Notaas em 127.0.0.1 →
// Postgres descartável com a migration 0017. XML 100% sintético. Prova que a
// função:
//   - só trata NF-e autorizada/cancelada, pelo invoiceId GRAVADO;
//   - na 1ª vez valida e grava os BYTES originais em nfe_xml_autorizados uma
//     única vez, com auditoria NFE_XML_ARMAZENADO;
//   - depois serve do banco sem chamar a Notaas;
//   - classifica erros da Notaas e recusa XML inválido/divergente sem gravar;
//   - não muda o documento fiscal, não emite; logs sem XML nem segredos.
//
// Exige NFE_TEST_DATABASE_URL (Postgres local) e NFE_DENO_BIN; sem eles, é pulado.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { nfeDocumentos } from '@/db/schema/fiscal';
import {
  consultarStatusNfeServico,
  emitirNfeHomologacaoServico,
  prepararNfeServico,
  type ContextoNfe,
} from '@/lib/fiscal/nfe-servico';
import { criarGatewayEdge } from '@/lib/fiscal/nfe-gateway-edge';
import type { GatewayNfe } from '@/lib/fiscal/nfe-gateway';
import { criarBancoDescartavel, temBancoDescartavel, type BancoDescartavel } from '../helpers/banco-descartavel';
import { ATOR_TESTE, CNPJ_CLIENTE_TESTE, REGRAS_TESTE, criarVenda, seedFiscal } from '../helpers/fixture-venda';
import { iniciarNotaasMock, xmlDe, type CenarioXml, type NotaasMock } from '../helpers/notaas-mock';
import { instalaBloqueioRedeExterna } from '../helpers/rede-local';
import { DENO, subirEdgeLocal, type EdgeLocal } from '../helpers/edge-local';

const habilitado = temBancoDescartavel && DENO !== '';
const SEGREDO = `teste-interno-${randomBytes(16).toString('hex')}`;
const API_KEY = `ntaas_teste_${randomBytes(12).toString('hex')}`;
const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');

describe.skipIf(!habilitado)('6E.3 — Edge nfe-xml (Edge real + mock local, XML sintético)', { timeout: 120_000 }, () => {
  let banco: BancoDescartavel;
  let mock: NotaasMock;
  let edge: EdgeLocal;
  let desfazTrava: () => void;

  const ctx = (gateway: GatewayNfe): ContextoNfe => ({ db: banco.db, gateway, ator: ATOR_TESTE, regras: REGRAS_TESTE, emissaoAutorizada: true });
  const gatewayEdge = () => criarGatewayEdge({ urlFuncoes: edge.url, segredo: SEGREDO, timeoutMs: 15_000, timeoutConsultaMs: 15_000 });
  const linha = async (id: string) => (await banco.db.select().from(nfeDocumentos).where(eq(nfeDocumentos.id, id)))[0];

  async function xml(documentoId: unknown, segredo = SEGREDO) {
    const r = await fetch(`${edge.url}/nfe-xml`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-fiscal-secret': segredo },
      body: JSON.stringify({ documentoId }),
    });
    return { status: r.status, corpo: (await r.json()) as Record<string, unknown> };
  }

  const documento = async (id: string) => (await banco.sql`select to_jsonb(t) j from nfe_documentos t where id = ${id}`)[0].j;
  const registro = async (id: string) =>
    (await banco.sql<{ xml: Buffer; sha256: string; bytes: number; ambiente: string }[]>`select xml, sha256, bytes, ambiente from nfe_xml_autorizados where documento_id = ${id}`)[0];
  const eventos = async (id: string) =>
    (await banco.sql<{ e: string }[]>`select dados_novos->>'evento' e from audit_logs where registro_id = ${id} and dados_novos->>'evento' like 'NFE_XML%' order by created_at, id`).map((r) => r.e);
  async function foto() {
    const [r] = await banco.sql`select (select md5(string_agg(t::text, '|' order by id)) from nfe_documentos t) docs,
      (select count(*) from nfe_xml_autorizados)::int xmls, (select count(*) from audit_logs)::int auditoria`;
    return r;
  }

  async function emitido() {
    const { vendaId } = await criarVenda(banco.db);
    const g = gatewayEdge();
    const prep = await prepararNfeServico(ctx(g), vendaId);
    const r = await emitirNfeHomologacaoServico(ctx(g), vendaId, prep.success ? prep.data.payloadHash! : '');
    if (!r.success) throw new Error(r.error);
    const d = await linha(r.data.documento.id);
    return { id: d.id, invoiceId: d.invoiceId! };
  }
  async function autorizado() {
    const e = await emitido();
    mock.autoriza(e.invoiceId);
    await consultarStatusNfeServico(ctx(gatewayEdge()), e.id);
    expect(await linha(e.id)).toMatchObject({ status: 'issued', tpAmb: 2, serie: 1 });
    mock.reinicia('202');
    return e;
  }
  const xmlEsperado = (invoiceId: string) => xmlDe(mock.notas.get(invoiceId)!);

  beforeAll(async () => {
    desfazTrava = instalaBloqueioRedeExterna();
    banco = await criarBancoDescartavel();
    await seedFiscal(banco.db, banco.sql);
    mock = await iniciarNotaasMock();
    edge = await subirEdgeLocal({ segredoInterno: SEGREDO, apiKey: API_KEY, notaasBaseUrl: mock.baseUrl, bancoUrl: banco.url });
  }, 120_000);

  afterAll(async () => {
    edge?.processo.kill();
    await mock?.encerrar();
    await banco?.encerrar();
    desfazTrava?.();
  }, 60_000);

  beforeEach(() => mock.reinicia('202'));

  it('1ª chamada: grava os bytes originais uma vez e audita; documento intacto; nenhuma emissão', async () => {
    const d = await autorizado();
    const antes = await documento(d.id);
    const emissoes = mock.chamadas.length;
    const esperado = xmlEsperado(d.invoiceId);
    const h = sha(esperado);
    const r = await xml(d.id);
    expect(r.status).toBe(200);
    expect(r.corpo).toMatchObject({ tipo: 'ok', origem: 'notaas', bytes: Buffer.byteLength(esperado), sha256: h, resumo: { modelo: 55, tpAmb: 2, cStat: 100 } });
    expect(r.corpo).not.toHaveProperty('copiaExterna');
    expect(r.corpo.xml).toBe(esperado);
    expect(r.corpo.resumo).not.toHaveProperty('destinatarioDocumento');

    const reg = await registro(d.id);
    expect(Buffer.from(reg.xml).equals(Buffer.from(esperado))).toBe(true);
    expect(reg).toMatchObject({ sha256: h, bytes: Buffer.byteLength(esperado), ambiente: 'homologacao' });
    expect(await eventos(d.id)).toEqual(['NFE_XML_ARMAZENADO']);
    expect(await documento(d.id)).toEqual(antes);
    expect(mock.pedidosXml).toEqual([d.invoiceId]);
    expect(mock.chamadas.length).toBe(emissoes);
  });

  it('chamadas seguintes servem do banco: sem Notaas, sem nova auditoria', async () => {
    const d = await autorizado();
    await xml(d.id);
    mock.reinicia('202');
    const antes = await foto();
    const r = await xml(d.id);
    expect(r.corpo).toMatchObject({ tipo: 'ok', origem: 'armazenado', sha256: (await registro(d.id)).sha256 });
    expect(r.corpo.xml).toBe(xmlEsperado(d.invoiceId));
    expect(mock.pedidosXml).toHaveLength(0);
    expect(await foto()).toEqual(antes);
  });

  it('10 chamadas simultâneas: um registro, uma auditoria', async () => {
    const d = await autorizado();
    const rs = await Promise.all(Array.from({ length: 10 }, () => xml(d.id)));
    for (const r of rs) expect(r.corpo).toMatchObject({ tipo: 'ok', sha256: sha(xmlEsperado(d.invoiceId)) });
    expect((await banco.sql`select count(*)::int n from nfe_xml_autorizados where documento_id = ${d.id}`)[0].n).toBe(1);
    expect(await eventos(d.id)).toEqual(['NFE_XML_ARMAZENADO']);
  });

  it('o XML gravado é imutável: UPDATE, DELETE e TRUNCATE são recusados', async () => {
    const d = await autorizado();
    await xml(d.id);
    await expect(banco.sql`update nfe_xml_autorizados set origem = 'notaas' where documento_id = ${d.id}`).rejects.toThrow(/imutáveis/);
    await expect(banco.sql`delete from nfe_xml_autorizados where documento_id = ${d.id}`).rejects.toThrow(/imutáveis/);
    await expect(banco.sql`truncate nfe_xml_autorizados cascade`).rejects.toThrow(/imutáveis/);
    expect(await registro(d.id)).toBeDefined();
  });

  it('documento sem autorização (queued) ou inexistente: recusa sem chamar a Notaas', async () => {
    const naFila = await emitido();
    mock.reinicia('202');
    expect(await xml(naFila.id)).toMatchObject({ status: 409, corpo: { tipo: 'falha', motivo: 'estado' } });
    expect(await xml('00000000-0000-4000-8000-000000000000')).toMatchObject({ status: 404 });
    expect(mock.pedidosXml).toHaveLength(0);
  });

  it('chamada sem segredo, com corpo extra ou id inválido: recusa antes de tudo', async () => {
    const d = await autorizado();
    expect((await xml(d.id, 'errado')).status).toBe(401);
    const extra = await fetch(`${edge.url}/nfe-xml`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-fiscal-secret': SEGREDO },
      body: JSON.stringify({ documentoId: d.id, invoiceId: 'outro' }),
    });
    expect(extra.status).toBe(400);
    expect((await xml('nao-e-uuid')).status).toBe(400);
    expect(mock.pedidosXml).toHaveLength(0);
  });

  it.each([
    ['404', { tipo: 'nao_encontrada' }],
    ['409', { tipo: 'falha', motivo: 'status_incompativel' }],
    ['401', { tipo: 'falha', motivo: 'recusada' }],
    ['429', { tipo: 'falha', motivo: 'recusada', retryAfterSegundos: 21 }],
    ['500', { tipo: 'falha', motivo: 'erro_servidor' }],
    ['timeout', { tipo: 'falha', motivo: 'timeout' }],
    ['json', { tipo: 'falha', motivo: 'resposta_inesperada' }],
    ['mal_formado', { tipo: 'falha', motivo: 'resposta_inesperada' }],
    ['doctype', { tipo: 'falha', motivo: 'resposta_inesperada' }],
    ['sem_protocolo', { tipo: 'falha', motivo: 'resposta_inesperada' }],
  ] as [CenarioXml, Record<string, unknown>][])('Notaas %s → %o; nada gravado; sem repetir', async (cenario, esperado) => {
    const d = await autorizado();
    mock.cenarioXml = cenario;
    const antes = await foto();
    const r = await xml(d.id);
    expect(r.corpo).toMatchObject(esperado);
    expect(r.corpo).not.toHaveProperty('xml');
    expect(mock.pedidosXml).toHaveLength(1);
    expect(await foto()).toEqual(antes);
  });

  it.each([
    ['outra_chave', ['chave']],
    ['tpamb1', ['ambiente']],
    ['valor_diferente', ['valor_total']],
  ] as [CenarioXml, string[]][])('XML de outra nota/ambiente/valor (%s) → divergente; nada gravado', async (cenario, campos) => {
    const d = await autorizado();
    mock.cenarioXml = cenario;
    const r = await xml(d.id);
    expect(r.corpo.tipo).toBe('divergente');
    expect(r.corpo.divergencias).toEqual(expect.arrayContaining(campos));
    expect(r.corpo).not.toHaveProperty('xml');
    expect(await registro(d.id)).toBeUndefined();
  });

  it('logs da Edge: sem XML, API key, segredo ou documento do destinatário', () => {
    const logs = edge.logs();
    expect(logs).toContain('[nfe-xml]');
    for (const proibido of ['<nfeProc', API_KEY, SEGREDO, CNPJ_CLIENTE_TESTE]) expect(logs).not.toContain(proibido);
  });
});
