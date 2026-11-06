// @vitest-environment node
//
// 6E.6 — Edge nfe-danfe REAL (Deno) → mock da Notaas em 127.0.0.1 → Postgres
// descartável. XML 100% sintético. Prova que:
//   - o DANFE sai como PDF, gerado do MESMO XML que a nfe-xml guarda (hash);
//   - na 1ª vez o XML é guardado (uma vez); depois tudo sai do banco;
//   - as recusas da nfe-xml valem igual (sem segredo, estado, Notaas falhou,
//     XML divergente) e nada é gravado;
//   - a cadeia completa do app (gateway edge → serviço → auditoria) entrega
//     XML idêntico ao guardado e DANFE em PDF;
//   - não emite, não muda o documento; logs sem XML nem segredos.
//
// Exige NFE_TEST_DATABASE_URL (Postgres local) e NFE_DENO_BIN; sem eles, é pulado.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { nfeDocumentos } from '@/db/schema/fiscal';
import {
  consultarStatusNfeServico,
  emitirNfeHomologacaoServico,
  prepararNfeServico,
  type ContextoNfe,
} from '@/lib/fiscal/nfe-servico';
import { criarGatewayEdge } from '@/lib/fiscal/nfe-gateway-edge';
import type { GatewayNfe } from '@/lib/fiscal/nfe-gateway';
import { obterArquivoNfeServico } from '@/lib/fiscal/nfe-arquivos';
import { criarBancoDescartavel, temBancoDescartavel, type BancoDescartavel } from '../helpers/banco-descartavel';
import { ATOR_TESTE, CNPJ_CLIENTE_TESTE, REGRAS_TESTE, criarVenda, seedFiscal } from '../helpers/fixture-venda';
import { iniciarNotaasMock, xmlDe, type NotaasMock } from '../helpers/notaas-mock';
import { instalaBloqueioRedeExterna } from '../helpers/rede-local';
import { DENO, subirEdgeLocal, type EdgeLocal } from '../helpers/edge-local';

const habilitado = temBancoDescartavel && DENO !== '';
const SEGREDO = `teste-interno-${randomBytes(16).toString('hex')}`;
const API_KEY = `ntaas_teste_${randomBytes(12).toString('hex')}`;
const sha = (b: string | Uint8Array) => createHash('sha256').update(b).digest('hex');

describe.skipIf(!habilitado)('6E.6 — Edge nfe-danfe (Edge real + mock local, XML sintético)', { timeout: 120_000 }, () => {
  let banco: BancoDescartavel;
  let mock: NotaasMock;
  let edge: EdgeLocal;
  let desfazTrava: () => void;

  const ctx = (gateway: GatewayNfe): ContextoNfe => ({ db: banco.db, gateway, ator: ATOR_TESTE, regras: REGRAS_TESTE, emissaoAutorizada: true });
  const gatewayEdge = () => criarGatewayEdge({ urlFuncoes: edge.url, segredo: SEGREDO, timeoutMs: 15_000, timeoutConsultaMs: 15_000, timeoutArquivoMs: 30_000 });
  const linha = async (id: string) => (await banco.db.select().from(nfeDocumentos).where(eq(nfeDocumentos.id, id)))[0];

  async function danfe(documentoId: unknown, segredo = SEGREDO, metodo = 'POST') {
    const r = await fetch(`${edge.url}/nfe-danfe`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', 'x-fiscal-secret': segredo },
      body: metodo === 'POST' ? JSON.stringify({ documentoId }) : undefined,
    });
    const tipo = r.headers.get('content-type') ?? '';
    return {
      status: r.status,
      tipo,
      headers: r.headers,
      pdf: tipo.startsWith('application/pdf') ? new Uint8Array(await r.arrayBuffer()) : null,
      corpo: tipo.startsWith('application/json') ? ((await r.json()) as Record<string, unknown>) : null,
    };
  }

  const documento = async (id: string) => (await banco.sql`select to_jsonb(t) j from nfe_documentos t where id = ${id}`)[0].j;
  const registro = async (id: string) =>
    (await banco.sql<{ xml: Buffer; sha256: string }[]>`select xml, sha256 from nfe_xml_autorizados where documento_id = ${id}`)[0];
  const eventos = async (id: string) =>
    (await banco.sql<{ e: string }[]>`select dados_novos->>'evento' e from audit_logs where registro_id = ${id}
       and dados_novos->>'evento' in ('NFE_XML_ARMAZENADO', 'NFE_XML_BAIXADO', 'NFE_DANFE_GERADO') order by created_at, id`).map((r) => r.e);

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
    expect(await linha(e.id)).toMatchObject({ status: 'issued', tpAmb: 2 });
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

  it('1ª vez: PDF A4 do XML autorizado, XML guardado uma vez; documento intacto; nenhuma emissão', async () => {
    const d = await autorizado();
    const antes = await documento(d.id);
    const emissoes = mock.chamadas.length;
    const r = await danfe(d.id);
    expect(r.status).toBe(200);
    expect(r.tipo).toBe('application/pdf');
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(new TextDecoder('latin1').decode(r.pdf!.slice(0, 5))).toBe('%PDF-');
    const pdf = await PDFDocument.load(r.pdf!);
    expect(pdf.getPageCount()).toBe(Number(r.headers.get('x-danfe-folhas')));
    expect(pdf.getPage(0).getWidth()).toBeCloseTo(595.28, 1);
    expect(r.headers.get('x-xml-sha256')).toBe(sha(xmlEsperado(d.invoiceId)));
    expect((await registro(d.id)).sha256).toBe(sha(xmlEsperado(d.invoiceId)));
    expect(await eventos(d.id)).toEqual(['NFE_XML_ARMAZENADO']);
    expect(mock.pedidosXml).toEqual([d.invoiceId]);
    expect(await documento(d.id)).toEqual(antes);
    expect(mock.chamadas.length).toBe(emissoes);
  });

  it('depois: sai do banco, sem Notaas; o mesmo XML dá o mesmo PDF', async () => {
    const d = await autorizado();
    const a = await danfe(d.id);
    mock.reinicia('202');
    const b = await danfe(d.id);
    expect(mock.pedidosXml).toHaveLength(0);
    expect(Buffer.from(b.pdf!).equals(Buffer.from(a.pdf!))).toBe(true);
    expect(await eventos(d.id)).toEqual(['NFE_XML_ARMAZENADO']);
  });

  it('recusas: sem segredo 401, GET 405, corpo extra 400, não autorizada 409 — sem Notaas, sem gravar', async () => {
    const naFila = await emitido();
    mock.reinicia('202');
    expect((await danfe(naFila.id, 'errado')).status).toBe(401);
    expect((await danfe(naFila.id, SEGREDO, 'GET')).status).toBe(405);
    const extra = await fetch(`${edge.url}/nfe-danfe`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-fiscal-secret': SEGREDO },
      body: JSON.stringify({ documentoId: naFila.id, invoiceId: 'outro' }),
    });
    expect(extra.status).toBe(400);
    expect(await danfe(naFila.id)).toMatchObject({ status: 409, corpo: { tipo: 'falha', motivo: 'estado' } });
    expect(await danfe('00000000-0000-4000-8000-000000000000')).toMatchObject({ status: 404 });
    expect(mock.pedidosXml).toHaveLength(0);
    expect(await registro(naFila.id)).toBeUndefined();
  });

  it('Notaas sem o XML ou XML divergente: JSON da nfe-xml, nenhum PDF, nada gravado', async () => {
    const d = await autorizado();
    mock.cenarioXml = '404';
    expect(await danfe(d.id)).toMatchObject({ status: 200, pdf: null, corpo: { tipo: 'nao_encontrada' } });
    mock.reinicia('202');
    mock.cenarioXml = 'outra_chave';
    const r = await danfe(d.id);
    expect(r.pdf).toBeNull();
    expect(r.corpo).toMatchObject({ tipo: 'divergente' });
    expect(await registro(d.id)).toBeUndefined();
  });

  it('cadeia do app (gateway edge → serviço): XML idêntico ao guardado, DANFE em PDF, cada acesso auditado', async () => {
    const d = await autorizado();
    const g = gatewayEdge();
    const xml = await obterArquivoNfeServico({ db: banco.db, gateway: g, ator: ATOR_TESTE }, d.id, 'xml', 'baixar');
    if (!xml.success) throw new Error(xml.error);
    expect(Buffer.from(xml.data.conteudo).equals(Buffer.from(xmlEsperado(d.invoiceId)))).toBe(true);
    expect(Buffer.from(xml.data.conteudo).equals((await registro(d.id)).xml)).toBe(true);
    const pdf = await obterArquivoNfeServico({ db: banco.db, gateway: g, ator: ATOR_TESTE }, d.id, 'danfe', 'visualizar');
    if (!pdf.success) throw new Error(pdf.error);
    expect(pdf.data.xmlSha256).toBe(xml.data.xmlSha256);
    expect(await eventos(d.id)).toEqual(['NFE_XML_ARMAZENADO', 'NFE_XML_BAIXADO', 'NFE_DANFE_GERADO']);
    expect(mock.pedidosXml).toEqual([d.invoiceId]); // a Notaas só foi chamada uma vez
  });

  it('logs da Edge: sem XML, API key, segredo ou documento do destinatário', () => {
    const logs = edge.logs();
    expect(logs).toContain('[nfe-danfe]');
    for (const proibido of ['<nfeProc', API_KEY, SEGREDO, CNPJ_CLIENTE_TESTE]) expect(logs).not.toContain(proibido);
  });
});
