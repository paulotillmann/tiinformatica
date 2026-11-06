// @vitest-environment node
//
// 6E.2 — XML autorizado: leitor de XML, interpretação da resposta da Notaas,
// resumo do nfeProc e conferência com o documento. Tudo puro e com XML
// SINTÉTICO (tests/helpers/notaas-mock.ts → xmlDe); nenhum dado real.

import { describe, it, expect } from 'vitest';
import { leXml, filho, filhos, texto, XmlInvalido } from '@/supabase/functions/_shared/xml-leitor';
import {
  baixarXmlNaNotaas,
  confereXml,
  interpretaXml,
  resumeNfeProc,
  type DocumentoParaXml,
  type ResumoNfeProc,
} from '@/supabase/functions/_shared/nfe-xml';
import { xmlDe, type NotaMock } from '../helpers/notaas-mock';

const CHAVE = '31260911444777000161550010000000071000000070';
const NOTA: NotaMock = {
  invoiceId: '00000000-0000-4000-9000-000000000007', status: 'issued', tpAmb: 2,
  payload: { dest: { cnpj: '12345678000195' }, pagamentos: [{ valor: 380 }] },
  createdAt: '2026-09-28T15:00:00Z', numero: 7, serie: 1, chaveAcesso: CHAVE, protocolo: '131260000000007',
  cStat: 100, xMotivo: 'Autorizado o uso da NF-e', dhRecbto: '2026-09-28T12:01:02-03:00', errorMessage: null,
};
const DOC: DocumentoParaXml = {
  chaveAcesso: CHAVE, protocolo: '131260000000007', numero: 7, serie: 1, tpAmb: 2, ambiente: 'homologacao',
  valorTotal: '380.00', destinatarioDocumento: '12.345.678/0001-95',
};
const resumo = (xml = xmlDe(NOTA)): ResumoNfeProc => {
  const l = resumeNfeProc(xml);
  if (l.tipo !== 'ok') throw new Error(l.motivo);
  return l.resumo;
};

describe('leXml — leitor estrito', () => {
  it('lê elementos, atributos, prefixos, entidades, CDATA e comentários', () => {
    const r = leXml('﻿<?xml version="1.0"?><!-- c --><a:raiz xmlns:a="u" x=\'1\'><b>T &amp; &lt;x&gt; &#65;&#x42;</b><c/><b><![CDATA[<cru & solto>]]></b></a:raiz>');
    expect(r.nome).toBe('raiz');
    expect(r.atributos).toEqual({ 'xmlns:a': 'u', x: '1' });
    expect(texto(r, 'b')).toBe('T & <x> AB');
    expect(filhos(r, 'b')[1].texto).toBe('<cru & solto>');
    expect(filho(r, 'c')).toMatchObject({ nome: 'c', filhos: [] });
    expect(texto(r, 'nada')).toBeNull();
  });

  it.each([
    ['DOCTYPE/ENTITY (XXE)', '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x>&e;</x>'],
    ['entidade desconhecida', '<x>&e;</x>'],
    ['"&" solto', '<x>a & b</x>'],
    ['tag sem fechar', '<x><y></x>'],
    ['fechamento trocado', '<x><y></z></x>'],
    ['duas raízes', '<x/><y/>'],
    ['texto fora da raiz', 'oi<x/>'],
    ['sem raiz', '<?xml version="1.0"?>'],
    ['atributo sem aspas', '<x a=1/>'],
    ['atributo repetido', '<x a="1" a="2"/>'],
    ['referência inválida', '<x>&#0;</x>'],
  ])('recusa: %s', (_, xml) => {
    expect(() => leXml(xml)).toThrow(XmlInvalido);
  });

  it('recusa XML acima do limite sem tentar ler', () => {
    expect(() => leXml(`<x>${'a'.repeat(50)}</x>`, 20)).toThrow(/grande demais/);
  });
});

describe('interpretaXml — resposta HTTP de GET /xml', () => {
  const xml = xmlDe(NOTA);
  it('200 com application/xml (ou text/xml) = ok, XML intacto', () => {
    expect(interpretaXml(200, 'application/xml; charset=utf-8', xml, null)).toEqual({ tipo: 'ok', xml, httpStatus: 200, contentType: 'application/xml; charset=utf-8' });
    expect(interpretaXml(200, 'text/xml', xml, null).tipo).toBe('ok');
  });
  it('200 que não é XML (JSON, HTML, vazio) = resposta_inesperada', () => {
    for (const [ct, corpo] of [['application/json', '{"xmlUrl":"x"}'], ['text/html', '<html></html>'], ['application/xml', '']] as const) {
      expect(interpretaXml(200, ct, corpo, null)).toMatchObject({ tipo: 'falha', motivo: 'resposta_inesperada' });
    }
  });
  it.each([
    [404, { tipo: 'nao_encontrada' }],
    [409, { tipo: 'falha', motivo: 'status_incompativel' }],
    [400, { tipo: 'falha', motivo: 'recusada' }],
    [401, { tipo: 'falha', motivo: 'recusada' }],
    [403, { tipo: 'falha', motivo: 'recusada' }],
    [500, { tipo: 'falha', motivo: 'erro_servidor' }],
    [503, { tipo: 'falha', motivo: 'erro_servidor' }],
  ])('HTTP %i', (http, esperado) => {
    expect(interpretaXml(http, 'application/json', '{}', null)).toMatchObject(esperado);
  });
  it('429 repassa o Retry-After', () => {
    expect(interpretaXml(429, null, '', '21')).toMatchObject({ tipo: 'falha', motivo: 'recusada', retryAfterSegundos: 21 });
  });
});

describe('resumeNfeProc', () => {
  it('extrai identificação e autorização do nfeProc sintético', () => {
    expect(resumo()).toEqual({
      versao: '4.00', chave: CHAVE, chaveProtocolo: CHAVE, modelo: 55, serie: 1, numero: 7, tpAmb: 2, tpAmbProtocolo: 2,
      dhEmi: '2026-09-28T12:00:00-03:00', cStat: 100, xMotivo: 'Autorizado o uso da NF-e', protocolo: '131260000000007',
      dhRecbto: '2026-09-28T12:01:02-03:00', emitenteCnpj: '11444777000161', destinatarioDocumento: '12345678000195',
      valorTotal: '380.00', quantidadeItens: 1,
    });
  });
  it.each([
    ['sem protocolo', xmlDe(NOTA, { semProtocolo: true }), /protocolo/],
    ['raiz errada (só a NFe)', '<NFe><infNFe Id="NFe1"/></NFe>', /raiz/],
    ['Id sem chave', '<nfeProc><NFe><infNFe Id="NFe123"/></NFe></nfeProc>', /Id/],
    ['mal formado', xmlDe(NOTA).replace('</nfeProc>', ''), /mal formado/],
  ])('inválido: %s', (_, xml, motivo) => {
    const l = resumeNfeProc(xml);
    expect(l.tipo).toBe('invalido');
    expect(l.tipo === 'invalido' && l.motivo).toMatch(motivo);
  });
});

describe('confereXml — o XML é deste documento?', () => {
  it('tudo igual = nenhuma divergência (documento com dígitos formatados)', () => {
    expect(confereXml(resumo(), DOC)).toEqual([]);
  });
  it('sem tp_amb gravado, o ambiente vem do documento (homologação = 2)', () => {
    expect(confereXml(resumo(), { ...DOC, tpAmb: null })).toEqual([]);
    expect(confereXml(resumo(xmlDe(NOTA, { tpAmb: 1 })), { ...DOC, tpAmb: null })).toContain('ambiente');
  });
  it.each([
    ['chave', { chaveAcesso: '9'.repeat(44) }],
    ['protocolo', { protocolo: '999' }],
    ['numero', { numero: 8 }],
    ['serie', { serie: 2 }],
    ['valor_total', { valorTotal: '380.01' }],
    ['destinatario', { destinatarioDocumento: '00000000000191' }],
    ['ambiente', { tpAmb: 1 }],
  ] as const)('acusa %s', (campo, mudanca) => {
    expect(confereXml(resumo(), { ...DOC, ...mudanca })).toContain(campo);
  });
  it('documento sem chave/protocolo/número gravados nunca confere', () => {
    expect(confereXml(resumo(), { ...DOC, chaveAcesso: null, protocolo: null, numero: null, serie: null })).toEqual(
      expect.arrayContaining(['chave', 'protocolo', 'numero', 'serie']),
    );
  });
  it('acusa chave do protocolo diferente, tpAmb do protocolo diferente e cStat não autorizado', () => {
    const r = resumo();
    expect(confereXml({ ...r, chaveProtocolo: '1'.repeat(44) }, DOC)).toContain('chave_protocolo');
    expect(confereXml({ ...r, tpAmbProtocolo: 1 }, DOC)).toContain('ambiente_protocolo');
    expect(confereXml({ ...r, cStat: 110 }, DOC)).toContain('cstat');
    expect(confereXml({ ...r, cStat: 150 }, DOC)).toEqual([]);
    expect(confereXml({ ...r, modelo: 65 }, DOC)).toContain('modelo');
  });
});

describe('baixarXmlNaNotaas — chamada HTTP (fetch falso)', () => {
  const cfg = (f: typeof fetch, timeoutMs = 1000) => ({ baseUrl: 'http://notaas.teste/api/v1/', apiKey: 'ntaas_chave_teste', timeoutMs, fetch: f });

  it('GET na URL do invoice, com x-api-key e Accept XML; uma chamada só', async () => {
    const pedidos: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      pedidos.push({ url, init });
      return new Response(xmlDe(NOTA), { status: 200, headers: { 'content-type': 'application/xml' } });
    }) as unknown as typeof fetch;
    const r = await baixarXmlNaNotaas(cfg(f), 'inv/1');
    expect(r.tipo).toBe('ok');
    expect(pedidos).toHaveLength(1);
    expect(pedidos[0].url).toBe('http://notaas.teste/api/v1/nfe/invoices/inv%2F1/xml');
    expect(pedidos[0].init.method).toBe('GET');
    expect(pedidos[0].init.headers).toMatchObject({ 'x-api-key': 'ntaas_chave_teste', Accept: 'application/xml' });
  });

  it('timeout e falha de rede viram falha, sem repetir; a chave nunca aparece na mensagem', async () => {
    let n = 0;
    const lento = ((_: string, init: RequestInit) => {
      n++;
      return new Promise((_r, rej) => init.signal!.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' }))));
    }) as unknown as typeof fetch;
    expect(await baixarXmlNaNotaas(cfg(lento, 30), 'a')).toMatchObject({ tipo: 'falha', motivo: 'timeout' });
    expect(n).toBe(1);
    const cai = (async () => { throw new Error('ECONNRESET ntaas_chave_teste'); }) as unknown as typeof fetch;
    const r = await baixarXmlNaNotaas(cfg(cai), 'a');
    expect(r).toMatchObject({ tipo: 'falha', motivo: 'resposta_inesperada' });
    expect(JSON.stringify(r)).not.toContain('ntaas_chave_teste');
  });

  it('erro da Notaas que ecoa a chave sai sanitizado', async () => {
    const f = (async () => new Response('{"error":"x"}', { status: 418 })) as unknown as typeof fetch;
    const r = await baixarXmlNaNotaas({ ...cfg(f), apiKey: 'ntaas_eco' }, 'a');
    expect(r).toMatchObject({ tipo: 'falha', motivo: 'recusada' });
    expect(JSON.stringify(r)).not.toContain('ntaas_eco');
  });
});
