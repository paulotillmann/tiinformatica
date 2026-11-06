// @vitest-environment node
//
// 6E.6 — rota GET /api/nfe/{documentoId}/{danfe|xml}: sem login (401) e sem
// acesso a /nfe (403) param ANTES de qualquer leitura; pedido inválido (400);
// erros do serviço viram HTTP sem detalhe interno; o arquivo sai com nome,
// tipo e cabeçalhos de não-cache. Sessão, permissão e serviço simulados.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  getSession: vi.fn(),
  userCanAccessRoute: vi.fn(),
  obterArquivoNfeServico: vi.fn(),
  obterGatewayNfe: vi.fn(() => ({ modo: 'edge' })),
}));
vi.mock('@/lib/auth/server', () => ({ auth: { api: { getSession: m.getSession } } }));
vi.mock('@/lib/auth/permissions', () => ({ userCanAccessRoute: m.userCanAccessRoute }));
vi.mock('@/lib/db/client', () => ({ db: { banco: 'simulado' } }));
vi.mock('@/lib/fiscal/nfe-gateway', () => ({ obterGatewayNfe: m.obterGatewayNfe }));
vi.mock('@/lib/fiscal/nfe-arquivos', () => ({ obterArquivoNfeServico: m.obterArquivoNfeServico }));

import { GET } from '@/app/api/nfe/[documentoId]/[arquivo]/route';

const ID = '00000000-0000-4000-8000-00000000d001';
const CHAVE = '3'.repeat(44);
const USUARIO = { id: 'u-1', name: 'Operador', email: 'op@exemplo.invalid' };

const chama = (arquivo: string, finalidade: string | null = 'baixar', id = ID) => {
  const url = `http://localhost/api/nfe/${id}/${arquivo}${finalidade ? `?finalidade=${finalidade}` : ''}`;
  return GET(new Request(url, { headers: { 'user-agent': 'vitest', 'x-forwarded-for': '10.0.0.1, 10.0.0.2' } }), {
    params: Promise.resolve({ documentoId: id, arquivo }),
  });
};

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  m.obterGatewayNfe.mockReturnValue({ modo: 'edge' });
  m.getSession.mockResolvedValue({ user: USUARIO });
  m.userCanAccessRoute.mockResolvedValue(true);
});

describe('acesso', () => {
  it('sem login → 401; nada é lido', async () => {
    m.getSession.mockResolvedValue(null);
    const r = await chama('xml');
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ error: 'Sessão expirada. Faça login novamente.' });
    expect(m.userCanAccessRoute).not.toHaveBeenCalled();
    expect(m.obterArquivoNfeServico).not.toHaveBeenCalled();
  });

  it('sem acesso à tela /nfe → 403; nada é lido', async () => {
    m.userCanAccessRoute.mockResolvedValue(false);
    const r = await chama('danfe', 'visualizar');
    expect(r.status).toBe(403);
    expect(m.userCanAccessRoute).toHaveBeenCalledWith('u-1', '/nfe');
    expect(m.obterArquivoNfeServico).not.toHaveBeenCalled();
  });

  it('arquivo desconhecido → 400 sem chamar o serviço', async () => {
    const r = await chama('pdf');
    expect(r.status).toBe(400);
    expect(m.obterArquivoNfeServico).not.toHaveBeenCalled();
  });

  it('falha ao ler a sessão → 500 genérico, sem detalhe', async () => {
    m.getSession.mockRejectedValue(new Error('detalhe interno do banco'));
    const r = await chama('xml');
    expect(r.status).toBe(500);
    expect(JSON.stringify(await r.json())).not.toContain('detalhe interno');
  });
});

describe('repasse ao serviço', () => {
  it('passa id, arquivo, finalidade e o ator da sessão (IP e navegador)', async () => {
    m.obterArquivoNfeServico.mockResolvedValue({ success: false, codigo: 'DOCUMENTO_NAO_ENCONTRADO', error: 'Documento fiscal não encontrado.' });
    await chama('danfe', 'imprimir');
    expect(m.obterArquivoNfeServico).toHaveBeenCalledWith(
      expect.objectContaining({ ator: { userId: 'u-1', userName: 'Operador', userEmail: 'op@exemplo.invalid', ipAddress: '10.0.0.1', userAgent: 'vitest' } }),
      ID, 'danfe', 'imprimir',
    );
  });

  it('sem ?finalidade, vale "baixar"', async () => {
    m.obterArquivoNfeServico.mockResolvedValue({ success: false, codigo: 'PARAMETRO_INVALIDO', error: 'x' });
    await chama('xml', null);
    expect(m.obterArquivoNfeServico).toHaveBeenCalledWith(expect.anything(), ID, 'xml', 'baixar');
  });

  it.each([
    ['PARAMETRO_INVALIDO', 400],
    ['DOCUMENTO_NAO_ENCONTRADO', 404],
    ['ESTADO_NAO_PERMITE', 409],
    ['DADOS_EXTERNOS_CONFLITANTES', 409],
    ['INTEGRACAO_DESATIVADA', 503],
    ['CONFERENCIA_EXTERNA_FALHOU', 502],
    ['FALHA_INTERNA', 500],
  ])('%s → HTTP %i com a mensagem do serviço', async (codigo, status) => {
    m.obterArquivoNfeServico.mockResolvedValue({ success: false, codigo, error: `mensagem ${codigo}` });
    const r = await chama('xml');
    expect(r.status).toBe(status);
    expect(await r.json()).toEqual({ error: `mensagem ${codigo}` });
    expect(r.headers.get('cache-control')).toBe('no-store');
  });
});

describe('entrega', () => {
  const xml = new TextEncoder().encode('<nfeProc/>');
  const pdf = new TextEncoder().encode('%PDF-1.7');

  it('XML: anexo com o nome da chave, bytes exatos, sem cache, nosniff', async () => {
    m.obterArquivoNfeServico.mockResolvedValue({ success: true, data: { nome: `${CHAVE}-procNFe.xml`, tipoMime: 'application/xml', conteudo: xml, xmlSha256: 'a'.repeat(64) } });
    const r = await chama('xml');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('application/xml');
    expect(r.headers.get('content-disposition')).toBe(`attachment; filename="${CHAVE}-procNFe.xml"`);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('x-xml-sha256')).toBe('a'.repeat(64));
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(xml);
  });

  it('DANFE para visualizar/imprimir: inline; para baixar: anexo', async () => {
    m.obterArquivoNfeServico.mockResolvedValue({ success: true, data: { nome: `DANFE-${CHAVE}.pdf`, tipoMime: 'application/pdf', conteudo: pdf, xmlSha256: 'b'.repeat(64) } });
    expect((await chama('danfe', 'visualizar')).headers.get('content-disposition')).toBe(`inline; filename="DANFE-${CHAVE}.pdf"`);
    expect((await chama('danfe', 'imprimir')).headers.get('content-disposition')).toMatch(/^inline;/);
    expect((await chama('danfe', 'baixar')).headers.get('content-disposition')).toMatch(/^attachment;/);
  });
});
