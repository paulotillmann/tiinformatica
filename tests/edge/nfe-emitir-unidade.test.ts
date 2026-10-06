// @vitest-environment node
//
// Partes da Edge nfe-emitir sem banco nem Deno: regras de envio, leitura da
// resposta da Notaas e o cliente HTTP contra o mock LOCAL. Também o gateway
// do lado do Next. Nenhuma chamada sai da máquina (trava de rede ativa).

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { vereditoConteudo, vereditoEstado, leCorpo, emissaoHabilitada, type DocumentoParaEnvio } from '@/supabase/functions/nfe-emitir/regras';
import { emitirNaNotaas, interpretaEmissao, leRetryAfter, limpaTexto } from '@/supabase/functions/_shared/notaas';
import { jsonCanonico as jsonCanonicoEdge, sha256Hex } from '@/supabase/functions/_shared/json-canonico';
import { jsonCanonico, hashPayload, type PayloadNotaasNfe } from '@/lib/fiscal/nfe-payload';
import { criarGatewayEdge } from '@/lib/fiscal/nfe-gateway-edge';
import { emitirPeloGateway, gatewayDesativado, obterGatewayNfe } from '@/lib/fiscal/nfe-gateway';
import { iniciarNotaasMock, type NotaasMock } from '../helpers/notaas-mock';
import { exigeHostLocal, instalaBloqueioRedeExterna, RedeExternaBloqueada } from '../helpers/rede-local';

const HASH = 'a'.repeat(64);
const doc = (extra: Partial<DocumentoParaEnvio> = {}): DocumentoParaEnvio => ({
  id: '00000000-0000-4000-8000-000000000001',
  origem_tipo: 'venda',
  ambiente: 'homologacao',
  status: 'submitting',
  payload_envio: { modelo: 55 },
  payload_hash: HASH,
  envio_iniciado_em: new Date(),
  envio_processando_em: null,
  envio_incerto: false,
  invoice_id: null,
  ...extra,
});
const CFG = { ambiente: 'homologacao' };

describe('trava de rede dos testes', () => {
  it('recusa host externo antes de abrir conexão', async () => {
    expect(() => exigeHostLocal('https://platform.notaas.com.br/api/v1')).toThrow(RedeExternaBloqueada);
    expect(() => exigeHostLocal('https://ogjisnvvzmeppclhwkch.supabase.co')).toThrow(RedeExternaBloqueada);
    expect(exigeHostLocal('http://127.0.0.1:1234/x').hostname).toBe('127.0.0.1');
    const desfaz = instalaBloqueioRedeExterna();
    try {
      await expect(fetch('https://platform.notaas.com.br/api/v1/nfe/emitir')).rejects.toThrow(RedeExternaBloqueada);
    } finally {
      desfaz();
    }
  });
});

describe('Edge: corpo aceito', () => {
  it('3. só { documentoId: UUID }, nada mais', () => {
    expect(leCorpo({ documentoId: '00000000-0000-4000-8000-000000000001' })).toBe('00000000-0000-4000-8000-000000000001');
    expect(leCorpo({ documentoId: 'x' })).toBeNull();
    expect(leCorpo({ documentoId: '00000000-0000-4000-8000-000000000001', payload: {} })).toBeNull();
    expect(leCorpo({ documentoId: '00000000-0000-4000-8000-000000000001', ambiente: 'producao' })).toBeNull();
    expect(leCorpo({})).toBeNull();
    expect(leCorpo([])).toBeNull();
    expect(leCorpo(null)).toBeNull();
  });
});

describe('E6A: segunda trava da emissão na Edge (NFE_EMISSAO_HABILITADA)', () => {
  it('fail closed: só exatamente "true" libera', () => {
    expect(emissaoHabilitada('true')).toBe(true);
    for (const v of [undefined, null, '', 'false', 'sim', '1', 'TRUE', 'True', ' true', 'true ', 'yes', 'on']) {
      expect(emissaoHabilitada(v), `valor ${JSON.stringify(v)}`).toBe(false);
    }
  });

  it('a trava vem logo depois da autenticação e antes do corpo, do banco e da Notaas', () => {
    const fonte = readFileSync(resolve(__dirname, '../../supabase/functions/nfe-emitir/handler.ts'), 'utf8');
    const corpoHandler = fonte.slice(fonte.indexOf('return async function handler'));
    const pos = (trecho: string) => {
      const i = corpoHandler.indexOf(trecho);
      expect(i, trecho).toBeGreaterThan(-1);
      return i;
    };
    const autentica = pos('exigeChamadaInterna(req)');
    const trava = pos('emissaoHabilitada(deps.flagEmissao())');
    expect(autentica).toBeLessThan(trava);
    for (const depois of ['deps.sql', 'req.json()', 'from nfe_documentos', 'update nfe_documentos', 'emitirNaNotaas(']) {
      expect(trava, depois).toBeLessThan(pos(depois));
    }
    // A fiação de produção lê o Secret sem valor padrão.
    const ambiente = readFileSync(resolve(__dirname, '../../supabase/functions/nfe-emitir/ambiente.ts'), 'utf8');
    expect(ambiente).toMatch(/flagEmissao: \(\) => Deno\.env\.get\('NFE_EMISSAO_HABILITADA'\),/);
  });
});

describe('Edge: estado do documento (recusa sem gravar)', () => {
  it('pronto para envio', () => expect(vereditoEstado(doc())).toBeNull());
  it('7. status incompatível', () => {
    for (const status of ['queued', 'processing', 'issued', 'error', 'cancelled', 'inutilized']) {
      expect(vereditoEstado(doc({ status }))).toMatchObject({ acao: 'ignorar', motivo: 'ja_processado' });
    }
  });
  it('11. não reivindicado pelo Next', () => expect(vereditoEstado(doc({ envio_iniciado_em: null }))).toMatchObject({ motivo: 'nao_reivindicado' }));
  it('12. já tem invoiceId', () => expect(vereditoEstado(doc({ invoice_id: 'inv' }))).toMatchObject({ motivo: 'ja_processado' }));
  it('E4.1.1: processamento adquirido por outra execução (em curso ou abandonado)', () =>
    expect(vereditoEstado(doc({ envio_processando_em: new Date() }))).toMatchObject({ acao: 'ignorar', motivo: 'em_processamento' }));
  it('E4.1.1: envio incerto é outro motivo, separado do processamento', () =>
    expect(vereditoEstado(doc({ envio_incerto: true }))).toMatchObject({ acao: 'ignorar', motivo: 'envio_incerto' }));
  it('E4.1.1: marcador antigo NÃO expira (sem lease)', () =>
    expect(vereditoEstado(doc({ envio_processando_em: new Date(Date.now() - 30 * 24 * 3600_000) }))).toMatchObject({ motivo: 'em_processamento' }));
});

describe('Edge: conteúdo (recusa = certeza de não envio)', () => {
  it('tudo certo → enviar', () => expect(vereditoConteudo(doc(), CFG, HASH, true)).toEqual({ acao: 'enviar' }));
  it('5. ambiente do documento ou da config ≠ homologação', () => {
    expect(vereditoConteudo(doc({ ambiente: 'producao' }), CFG, HASH, true)).toMatchObject({ codigo: 'EDGE_AMBIENTE' });
    expect(vereditoConteudo(doc(), { ambiente: 'producao' }, HASH, true)).toMatchObject({ codigo: 'EDGE_AMBIENTE' });
  });
  it('6. configuração fiscal inativa', () => expect(vereditoConteudo(doc(), null, HASH, true)).toMatchObject({ codigo: 'EDGE_CONFIG_INATIVA' }));
  it('8. payload ausente', () => {
    expect(vereditoConteudo(doc({ payload_envio: null }), CFG, null, true)).toMatchObject({ codigo: 'EDGE_PAYLOAD_AUSENTE' });
    expect(vereditoConteudo(doc({ payload_envio: [] }), CFG, null, true)).toMatchObject({ codigo: 'EDGE_PAYLOAD_AUSENTE' });
  });
  it('9. hash ausente ou fora do formato', () => {
    expect(vereditoConteudo(doc({ payload_hash: null }), CFG, HASH, true)).toMatchObject({ codigo: 'EDGE_HASH_AUSENTE' });
    expect(vereditoConteudo(doc({ payload_hash: 'ABC' }), CFG, HASH, true)).toMatchObject({ codigo: 'EDGE_HASH_AUSENTE' });
  });
  it('10. hash divergente', () => expect(vereditoConteudo(doc(), CFG, 'b'.repeat(64), true)).toMatchObject({ codigo: 'EDGE_HASH_DIVERGENTE' }));
  it('origem inválida e API key ausente', () => {
    expect(vereditoConteudo(doc({ origem_tipo: 'os' }), CFG, HASH, true)).toMatchObject({ codigo: 'EDGE_ORIGEM_INVALIDA' });
    expect(vereditoConteudo(doc(), CFG, HASH, false)).toMatchObject({ codigo: 'EDGE_NOTAAS_NAO_CONFIGURADA' });
  });
});

describe('leitura da resposta de POST /nfe/emitir', () => {
  const ok = (corpo: object, status = 202) => interpretaEmissao(status, JSON.stringify(corpo), null);
  it('13/16. 202 válido → aceita, queued, tpAmb 2', () => {
    expect(ok({ invoiceId: 'inv-1', status: 'queued', tpAmb: 2, createdAt: '2026-09-27T12:00:00Z' }))
      .toEqual({ tipo: 'aceita', invoiceId: 'inv-1', status: 'queued', tpAmb: 2, criadaEm: '2026-09-27T12:00:00Z', httpStatus: 202 });
  });
  it('17. tpAmb ≠ 2 ou ausente é preservado para o alerta', () => {
    expect(ok({ invoiceId: 'inv', tpAmb: 1 })).toMatchObject({ tipo: 'aceita', tpAmb: 1 });
    expect(ok({ invoiceId: 'inv' })).toMatchObject({ tipo: 'aceita', tpAmb: null });
  });
  it('27. 202 sem invoiceId → incerta', () => expect(ok({ status: 'queued', tpAmb: 2 })).toMatchObject({ tipo: 'incerta', motivo: 'resposta_inesperada' }));
  it('26. JSON inválido em 202 → incerta', () => expect(interpretaEmissao(202, '{"invoiceId": ', null)).toMatchObject({ tipo: 'incerta', motivo: 'resposta_inesperada' }));
  it('18/21. 400 e 422 → rejeitada, com código e campos', () => {
    expect(interpretaEmissao(400, JSON.stringify({ error: { code: 'PAYLOAD_INVALID', message: 'faltou ncm', campos: ['items[0].ncm'] } }), null))
      .toEqual({ tipo: 'rejeitada', httpStatus: 400, codigo: 'PAYLOAD_INVALID', mensagem: 'faltou ncm', campos: ['items[0].ncm'] });
    expect(interpretaEmissao(422, JSON.stringify({ error: { code: 'CERT_MISSING', message: 'sem A1' } }), null)).toMatchObject({ tipo: 'rejeitada', codigo: 'CERT_MISSING' });
  });
  it('19/20. 401/403 → recusada, sem ecoar a mensagem da Notaas (pode trazer a chave)', () => {
    const r = interpretaEmissao(401, JSON.stringify({ error: { message: 'x-api-key ntaas_segredo_1234 inválida' } }), null, ['ntaas_segredo_1234']);
    expect(r).toMatchObject({ tipo: 'recusada', httpStatus: 401 });
    expect(JSON.stringify(r)).not.toContain('ntaas_segredo_1234');
    expect(interpretaEmissao(403, '{}', null)).toMatchObject({ tipo: 'recusada', httpStatus: 403 });
  });
  it('22. 429 → recusada com Retry-After', () => {
    expect(interpretaEmissao(429, '{}', '37')).toMatchObject({ tipo: 'recusada', httpStatus: 429, retryAfterSegundos: 37 });
    expect(leRetryAfter('Sun, 27 Sep 2026 12:01:00 GMT', Date.parse('Sun, 27 Sep 2026 12:00:00 GMT'))).toBe(60);
    expect(leRetryAfter('abc')).toBeNull();
    expect(leRetryAfter(null)).toBeNull();
  });
  it('23/24. 500/503 → incerta (nunca erro limpo)', () => {
    expect(interpretaEmissao(500, '{}', null)).toMatchObject({ tipo: 'incerta', motivo: 'erro_servidor', httpStatus: 500 });
    expect(interpretaEmissao(503, 'Service Unavailable', null)).toMatchObject({ tipo: 'incerta', motivo: 'erro_servidor', httpStatus: 503 });
  });
  it('mensagem externa é sanitizada', () => {
    expect(limpaTexto('erro ntaas_abc_123 e segredoX', ['segredoX'])).toBe('erro ntaas_[redacted] e [redacted]');
    expect(limpaTexto('x'.repeat(999))).toHaveLength(300);
  });
});

describe('cliente HTTP contra o mock local da Notaas', () => {
  let mock: NotaasMock;
  let desfazTrava: () => void;
  beforeAll(async () => {
    desfazTrava = instalaBloqueioRedeExterna();
    mock = await iniciarNotaasMock();
  });
  afterAll(async () => {
    await mock.encerrar();
    desfazTrava();
  });
  beforeEach(() => mock.reinicia());

  const cfg = () => ({ baseUrl: mock.baseUrl, apiKey: 'ntaas_chave_de_teste', timeoutMs: 800 });

  it('8. envia só o corpo recebido, com x-api-key, para /nfe/emitir — uma vez', async () => {
    const corpo = jsonCanonicoEdge({ modelo: 55, items: [{ ncm: '84713012' }] });
    const r = await emitirNaNotaas(cfg(), corpo);
    expect(r).toMatchObject({ tipo: 'aceita', tpAmb: 2 });
    expect(mock.chamadas).toHaveLength(1);
    expect(mock.chamadas[0]).toMatchObject({ caminho: '/api/v1/nfe/emitir', corpo, temApiKey: true, contentType: 'application/json' });
  });

  it('25. timeout → incerta e UMA única chamada', async () => {
    mock.cenario = 'timeout';
    const r = await emitirNaNotaas(cfg(), '{}');
    expect(r).toMatchObject({ tipo: 'incerta', motivo: 'timeout' });
    expect(mock.chamadas).toHaveLength(1);
  });

  it('429 real traz Retry-After', async () => {
    mock.cenario = '429';
    expect(await emitirNaNotaas(cfg(), '{}')).toMatchObject({ tipo: 'recusada', retryAfterSegundos: 37 });
  });

  it('401 do mock ecoa a chave; o resultado não', async () => {
    mock.cenario = '401';
    const r = await emitirNaNotaas(cfg(), '{}');
    expect(JSON.stringify(r)).not.toContain('ntaas_chave_de_teste');
  });

  it('falha de conexão → incerta', async () => {
    const r = await emitirNaNotaas({ ...cfg(), baseUrl: 'http://127.0.0.1:1/api/v1' }, '{}');
    expect(r).toMatchObject({ tipo: 'incerta' });
  });
});

describe('35 (parte Node). JSON canônico da Edge = o da E2', () => {
  it('mesmo texto e mesmo SHA-256 que lib/fiscal', async () => {
    const payloads: unknown[] = [
      { b: 1, a: { d: [2, { z: 1, y: undefined, x: 0 }], c: 'x' } },
      { infCpl: 'VENDA Nº 7', dest: { nome: 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL' }, valor: 1480, v2: 123.45, v3: 0.1 },
      { emoji: '💻 ção "aspas" \n', neg: -0, grande: 1e21, lista: [], vazio: {}, n: null, t: true },
    ];
    for (const p of payloads) {
      expect(jsonCanonicoEdge(p)).toBe(jsonCanonico(p));
      expect(await sha256Hex(jsonCanonicoEdge(p))).toBe(createHash('sha256').update(jsonCanonico(p), 'utf8').digest('hex'));
    }
    const payload = payloads[1] as PayloadNotaasNfe;
    expect(await sha256Hex(jsonCanonicoEdge(payload))).toBe(hashPayload(payload));
  });
});

describe('gateway do Next', () => {
  it('obterGatewayNfe: sem NFE_EMISSAO_HABILITADA=true continua desativado', () => {
    expect(obterGatewayNfe({})).toBe(gatewayDesativado);
    expect(obterGatewayNfe({ NEXT_PUBLIC_SUPABASE_URL: 'https://x.supabase.co', FISCAL_EDGE_SECRET: 's' })).toBe(gatewayDesativado);
    expect(obterGatewayNfe({ NFE_EMISSAO_HABILITADA: 'sim', NEXT_PUBLIC_SUPABASE_URL: 'https://x.supabase.co', FISCAL_EDGE_SECRET: 's' })).toBe(gatewayDesativado);
    expect(obterGatewayNfe({ NFE_EMISSAO_HABILITADA: 'true', NEXT_PUBLIC_SUPABASE_URL: 'https://x.supabase.co' })).toBe(gatewayDesativado);
    expect(obterGatewayNfe({ NFE_EMISSAO_HABILITADA: 'true', NEXT_PUBLIC_SUPABASE_URL: 'https://x.supabase.co', FISCAL_EDGE_SECRET: 's' }).modo).toBe('edge');
  });

  const fakeFetch = (status: number, corpo: string) =>
    (async () => new Response(corpo, { status })) as unknown as typeof fetch;

  it('corpo no contrato passa; fora dele: 4xx de recusa → recusada, resto → incerta', async () => {
    const g = (status: number, corpo: string) => criarGatewayEdge({ urlFuncoes: 'http://127.0.0.1:9/functions/v1', segredo: 's', fetch: fakeFetch(status, corpo) });
    expect(await emitirPeloGateway(g(200, JSON.stringify({ tipo: 'aceita', invoiceId: 'i', status: 'queued', tpAmb: 2 })), 'd')).toMatchObject({ tipo: 'aceita' });
    expect(await emitirPeloGateway(g(409, JSON.stringify({ tipo: 'ignorada', motivo: 'em_processamento', mensagem: 'x' })), 'd')).toMatchObject({ tipo: 'ignorada' });
    expect(await emitirPeloGateway(g(401, '{"error":"x"}'), 'd')).toMatchObject({ tipo: 'recusada', httpStatus: 401 });
    expect(await emitirPeloGateway(g(502, '<html>'), 'd')).toMatchObject({ tipo: 'incerta', motivo: 'erro_servidor' });
    expect(await emitirPeloGateway(g(546, ''), 'd')).toMatchObject({ tipo: 'incerta' });
  });

  it('rede caída ou timeout → incerta', async () => {
    const caida = criarGatewayEdge({ urlFuncoes: 'http://127.0.0.1:9', segredo: 's', fetch: (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch });
    expect(await emitirPeloGateway(caida, 'd')).toMatchObject({ tipo: 'incerta', motivo: 'resposta_inesperada' });
    const lenta = criarGatewayEdge({
      urlFuncoes: 'http://127.0.0.1:9', segredo: 's', timeoutMs: 50,
      fetch: ((_u: string, init: RequestInit) => new Promise((_r, rej) => init.signal?.addEventListener('abort', () => rej(new DOMException('x', 'AbortError'))))) as unknown as typeof fetch,
    });
    expect(await emitirPeloGateway(lenta, 'd')).toMatchObject({ tipo: 'incerta', motivo: 'timeout' });
  });

  it('manda só documentoId e o segredo no header; consultarStatus manda só documentoId (nunca o invoiceId)', async () => {
    let visto: { url: string; init: RequestInit } | null = null;
    const g = criarGatewayEdge({
      urlFuncoes: 'http://127.0.0.1:9/functions/v1', segredo: 'segredo-interno',
      fetch: (async (url: string, init: RequestInit) => { visto = { url, init }; return new Response('{}', { status: 500 }); }) as unknown as typeof fetch,
    });
    await g.emitir({ documentoId: 'doc-1' });
    expect(visto!.url).toBe('http://127.0.0.1:9/functions/v1/nfe-emitir');
    expect(JSON.parse(String(visto!.init.body))).toEqual({ documentoId: 'doc-1' });
    expect((visto!.init.headers as Record<string, string>)['x-fiscal-secret']).toBe('segredo-interno');
    visto = null;
    // 500 fora do contrato → falha (consulta nunca vira sucesso presumido)
    expect(await g.consultarStatus({ documentoId: 'd', invoiceId: 'invoice-do-chamador' })).toMatchObject({ tipo: 'falha', motivo: 'erro_servidor' });
    expect(visto!.url).toBe('http://127.0.0.1:9/functions/v1/nfe-status');
    expect(JSON.parse(String(visto!.init.body))).toEqual({ documentoId: 'd' });
    expect(String(visto!.init.body)).not.toContain('invoice-do-chamador');
  });
});
