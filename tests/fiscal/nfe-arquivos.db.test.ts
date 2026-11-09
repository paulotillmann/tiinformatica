// @vitest-environment node
//
// 6E.6 — DANFE e XML pela tela (lib/fiscal/nfe-arquivos.ts) contra o Postgres
// DESCARTÁVEL: só NF-e de homologação autorizada/cancelada; XML entregue com o
// MESMO hash guardado; DANFE só se for PDF; auditoria gravada antes da
// entrega (sem ela, nada sai); nota inválida recusada sem chamar a Edge.
// Gateway de teste (sem rede).

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { nfeDocumentos, type NfeDocumento } from '@/db/schema/fiscal';
import {
  consultarStatusNfeServico,
  emitirNfeHomologacaoServico,
  prepararNfeServico,
  type BancoNfe,
  type ContextoNfe,
} from '@/lib/fiscal/nfe-servico';
import { criarGatewayMock, respostas } from '@/lib/fiscal/nfe-gateway-mock';
import { gatewayDesativado, type GatewayNfe } from '@/lib/fiscal/nfe-gateway';
import { motivoRecusaArquivos, obterArquivoNfeServico, type ArquivoNfe, type FinalidadeArquivo } from '@/lib/fiscal/nfe-arquivos';
import { acoesDoDocumento } from '@/lib/fiscal/nfe-painel';
import { criarBancoDescartavel, temBancoDescartavel, type BancoDescartavel } from '../helpers/banco-descartavel';
import { ATOR_TESTE, REGRAS_TESTE, criarVenda, seedFiscal } from '../helpers/fixture-venda';

const sha = (b: string | Uint8Array) => createHash('sha256').update(b).digest('hex');
const PDF = new TextEncoder().encode('%PDF-1.7\n% DANFE de teste\n%%EOF');

const doc = (extra: Partial<NfeDocumento>) =>
  ({ ambiente: 'homologacao', status: 'issued', invoiceId: 'inv-1', chaveAcesso: '3'.repeat(44), ...extra }) as NfeDocumento;

describe('quando DANFE e XML existem (sem banco)', () => {
  it('homologação ou produção, autorizada ou cancelada, com invoiceId e chave', () => {
    expect(motivoRecusaArquivos(doc({}))).toBeNull();
    expect(motivoRecusaArquivos(doc({ status: 'cancelled' }))).toBeNull();
    for (const status of ['draft', 'submitting', 'queued', 'processing', 'error', 'denied']) {
      expect(motivoRecusaArquivos(doc({ status }))).toMatch(/autorizada ou cancelada/);
    }
    // Etapa 9: ler não depende da trava de produção — a nota existe.
    expect(motivoRecusaArquivos(doc({ ambiente: 'producao' }))).toBeNull();
    expect(motivoRecusaArquivos(doc({ ambiente: 'xyz' }))).toMatch(/ambiente desconhecido/);
    expect(motivoRecusaArquivos(doc({ invoiceId: null }))).toMatch(/identificação completa/);
    expect(motivoRecusaArquivos(doc({ chaveAcesso: null }))).toMatch(/identificação completa/);
  });

  it('a tela só oferece os botões com a mesma regra e a integração ligada', () => {
    const c = { gatewayModo: 'edge' as const, podeConciliar: false, emissaoAutorizada: false, ultima: true, ativoNaVenda: true };
    expect(acoesDoDocumento(doc({}), c).arquivos).toEqual({ permitido: true, motivo: null });
    expect(acoesDoDocumento(doc({ status: 'queued' }), c).arquivos.permitido).toBe(false);
    expect(acoesDoDocumento(doc({}), { ...c, gatewayModo: 'desativado' }).arquivos).toMatchObject({ permitido: false, motivo: expect.stringMatching(/integração/) });
  });
});

describe.skipIf(!temBancoDescartavel)('6E.6 — DANFE e XML (Postgres descartável)', { timeout: 30_000 }, () => {
  let banco: BancoDescartavel;
  const ctxNfe = (gateway: GatewayNfe): ContextoNfe => ({ db: banco.db, gateway, ator: ATOR_TESTE, regras: REGRAS_TESTE, emissaoAutorizada: true });
  const linha = async (id: string) => (await banco.db.select().from(nfeDocumentos).where(eq(nfeDocumentos.id, id)))[0];
  const auditorias = async (id: string) =>
    (await banco.sql<{ e: string; d: Record<string, unknown>; user_id: string; acao: string }[]>`
      select dados_novos->>'evento' e, dados_novos d, user_id, acao from audit_logs
       where registro_id = ${id} and dados_novos->>'evento' in ('NFE_XML_BAIXADO', 'NFE_DANFE_GERADO') order by created_at, id`);

  /** Gateway com o XML/DANFE da nota e registro das chamadas. */
  function gatewayArquivos(d: { chaveAcesso: string | null }, roteiro: { xml?: unknown; danfe?: unknown } = {}) {
    const xml = `<?xml version="1.0" encoding="UTF-8"?><nfeProc versao="4.00"><NFe><infNFe Id="NFe${d.chaveAcesso}"/></NFe></nfeProc>`;
    const chamadas: string[] = [];
    const g: GatewayNfe = {
      ...criarGatewayMock(),
      modo: 'edge',
      async obterXml({ documentoId }) {
        chamadas.push(`xml:${documentoId}`);
        return roteiro.xml ?? { tipo: 'ok', origem: 'armazenado', bytes: Buffer.byteLength(xml), sha256: sha(xml), xml, resumo: { chave: d.chaveAcesso } };
      },
      async gerarDanfe({ documentoId }) {
        chamadas.push(`danfe:${documentoId}`);
        return roteiro.danfe ?? { tipo: 'pdf', pdf: PDF, xmlSha256: sha(xml), folhas: 1 };
      },
    };
    return { g, chamadas, xml };
  }

  const pede = (gateway: GatewayNfe, id: string, arquivo: ArquivoNfe, finalidade: FinalidadeArquivo, db: BancoNfe = banco.db) =>
    obterArquivoNfeServico({ db, gateway, ator: ATOR_TESTE }, id, arquivo, finalidade);

  async function emitido() {
    const g = criarGatewayMock();
    const { vendaId } = await criarVenda(banco.db);
    const prep = await prepararNfeServico(ctxNfe(g), vendaId);
    const r = await emitirNfeHomologacaoServico(ctxNfe(g), vendaId, prep.success ? prep.data.payloadHash! : '');
    if (!r.success) throw new Error(r.error);
    return r.data.documento.id;
  }
  async function autorizado() {
    const id = await emitido();
    await consultarStatusNfeServico(ctxNfe(criarGatewayMock({ status: respostas.status('issued') })), id);
    const d = await linha(id);
    expect(d).toMatchObject({ status: 'issued', ambiente: 'homologacao' });
    return d;
  }

  beforeAll(async () => {
    banco = await criarBancoDescartavel();
    await seedFiscal(banco.db, banco.sql);
  }, 120_000);
  afterAll(async () => { await banco?.encerrar(); }, 60_000);

  it('XML: entrega exatamente os bytes do hash guardado, com nome da chave, e audita quem baixou', async () => {
    const d = await autorizado();
    const { g, xml } = gatewayArquivos(d);
    const antes = await linha(d.id);
    const r = await pede(g, d.id, 'xml', 'baixar');
    if (!r.success) throw new Error(r.error);
    expect(Buffer.from(r.data.conteudo).toString('utf8')).toBe(xml);
    expect(r.data).toMatchObject({ nome: `${d.chaveAcesso}-procNFe.xml`, tipoMime: 'application/xml', xmlSha256: sha(xml) });
    const a = await auditorias(d.id);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ e: 'NFE_XML_BAIXADO', acao: 'UPDATE', user_id: ATOR_TESTE.userId, d: { finalidade: 'baixar', xml_sha256: sha(xml), bytes: Buffer.byteLength(xml) } });
    expect(JSON.stringify(a[0].d)).not.toContain('nfeProc'); // nunca o XML na auditoria
    expect(await linha(d.id)).toEqual(antes); // documento intacto
  });

  it('DANFE: visualizar/imprimir/baixar auditam cada um com a finalidade', async () => {
    const d = await autorizado();
    const { g } = gatewayArquivos(d);
    for (const f of ['visualizar', 'imprimir', 'baixar'] as const) {
      const r = await pede(g, d.id, 'danfe', f);
      if (!r.success) throw new Error(r.error);
      expect(r.data).toMatchObject({ nome: `DANFE-${d.chaveAcesso}.pdf`, tipoMime: 'application/pdf' });
    }
    expect((await auditorias(d.id)).map((x) => [x.e, x.d.finalidade])).toEqual([
      ['NFE_DANFE_GERADO', 'visualizar'], ['NFE_DANFE_GERADO', 'imprimir'], ['NFE_DANFE_GERADO', 'baixar'],
    ]);
  });

  it('nota inválida: id ruim, inexistente, sem autorização ou integração desligada → recusa sem chamar a Edge', async () => {
    const naFila = await emitido();
    const { g, chamadas } = gatewayArquivos({ chaveAcesso: '3'.repeat(44) });
    expect(await pede(g, 'nao-e-uuid', 'xml', 'baixar')).toMatchObject({ success: false, codigo: 'PARAMETRO_INVALIDO' });
    expect(await pede(g, '00000000-0000-4000-8000-000000000000', 'xml', 'baixar')).toMatchObject({ success: false, codigo: 'DOCUMENTO_NAO_ENCONTRADO' });
    expect(await pede(g, naFila, 'danfe', 'visualizar')).toMatchObject({ success: false, codigo: 'ESTADO_NAO_PERMITE' });
    const d = await autorizado();
    expect(await pede(gatewayDesativado, d.id, 'xml', 'baixar')).toMatchObject({ success: false, codigo: 'INTEGRACAO_DESATIVADA' });
    expect(await pede(g, d.id, 'xml', 'visualizar')).toMatchObject({ success: false, codigo: 'PARAMETRO_INVALIDO' });
    expect(await pede(g, d.id, 'pdf' as ArquivoNfe, 'baixar')).toMatchObject({ success: false, codigo: 'PARAMETRO_INVALIDO' });
    expect(chamadas).toEqual([]);
    expect(await auditorias(naFila)).toEqual([]);
    expect(await auditorias(d.id)).toEqual([]);
  });

  it('XML que não confere (hash, tamanho ou chave) não é entregue nem auditado', async () => {
    const d = await autorizado();
    const { xml } = gatewayArquivos(d);
    const base = { tipo: 'ok', origem: 'armazenado', bytes: Buffer.byteLength(xml), sha256: sha(xml), xml, resumo: { chave: d.chaveAcesso } };
    for (const ruim of [
      { ...base, sha256: sha('outro') },
      { ...base, bytes: base.bytes + 1 },
      { ...base, resumo: { chave: '9'.repeat(44) } },
      { ...base, xml: `${xml} ` },
    ]) {
      expect(await pede(gatewayArquivos(d, { xml: ruim }).g, d.id, 'xml', 'baixar')).toMatchObject({ success: false, codigo: 'DADOS_EXTERNOS_CONFLITANTES' });
    }
    expect(await auditorias(d.id)).toEqual([]);
  });

  it.each([
    [{ tipo: 'nao_encontrada' }, 'CONFERENCIA_EXTERNA_FALHOU'],
    [{ tipo: 'divergente', divergencias: ['chave'] }, 'DADOS_EXTERNOS_CONFLITANTES'],
    [{ tipo: 'falha', motivo: 'estado', mensagem: 'x' }, 'ESTADO_NAO_PERMITE'],
    [{ tipo: 'falha', motivo: 'integridade', mensagem: 'x' }, 'DADOS_EXTERNOS_CONFLITANTES'],
    [{ tipo: 'falha', motivo: 'timeout', mensagem: 'detalhe interno da Edge' }, 'CONFERENCIA_EXTERNA_FALHOU'],
    [{ qualquer: 'coisa' }, 'CONFERENCIA_EXTERNA_FALHOU'],
  ])('falha da Edge %o → %s, sem auditoria e sem a mensagem crua', async (resposta, codigo) => {
    const d = await autorizado();
    const r = await pede(gatewayArquivos(d, { xml: resposta, danfe: resposta }).g, d.id, 'xml', 'baixar');
    expect(r).toMatchObject({ success: false, codigo });
    expect(JSON.stringify(r)).not.toContain('detalhe interno');
    const r2 = await pede(gatewayArquivos(d, { xml: resposta, danfe: resposta }).g, d.id, 'danfe', 'visualizar');
    expect(r2).toMatchObject({ success: false });
    expect(await auditorias(d.id)).toEqual([]);
  });

  it('DANFE que não é PDF ou sem hash do XML não é entregue', async () => {
    const d = await autorizado();
    const { xml } = gatewayArquivos(d);
    for (const ruim of [
      { tipo: 'pdf', pdf: new TextEncoder().encode('<html>'), xmlSha256: sha(xml), folhas: 1 },
      { tipo: 'pdf', pdf: PDF, xmlSha256: null, folhas: 1 },
    ]) {
      expect((await pede(gatewayArquivos(d, { danfe: ruim }).g, d.id, 'danfe', 'baixar')).success).toBe(false);
    }
    expect(await auditorias(d.id)).toEqual([]);
  });

  it('sem auditoria gravada, o arquivo não sai', async () => {
    const d = await autorizado();
    const { g } = gatewayArquivos(d);
    const semAuditoria = new Proxy(banco.db, {
      get(alvo, prop, recebedor) {
        if (prop === 'insert') return () => ({ values: async () => { throw new Error('auditoria indisponível (simulada)'); } });
        return Reflect.get(alvo, prop, recebedor);
      },
    });
    const r = await pede(g, d.id, 'xml', 'baixar', semAuditoria);
    expect(r).toMatchObject({ success: false, codigo: 'FALHA_INTERNA' });
    expect(r).not.toHaveProperty('data');
  });
});
