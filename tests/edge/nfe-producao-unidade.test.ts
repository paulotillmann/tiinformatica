// @vitest-environment node
//
// Etapa 9 — regras PURAS de produção, as mesmas nas Edges e no Next:
// ambiente-nfe (trava, tpAmb esperado, divergência), Org API da Notaas
// (ambiente do projeto), XML do evento de cancelamento, veredito da
// nfe-emitir, cancelamento em produção, corpo aceito pela nfe-xml e as ações
// que o painel oferece para documentos de produção.

import { describe, it, expect } from 'vitest';
import {
  ambienteDiverge,
  ehAmbienteNfe,
  PRODUCAO_NAO_AUTORIZADA,
  producaoAutorizada,
  recusaAmbiente,
  tpAmbEsperado,
} from '@/supabase/functions/_shared/ambiente-nfe';
import { consultarAmbienteNotaas, interpretaProjeto } from '@/supabase/functions/_shared/notaas-org';
import { confereEvento, resumeProcEvento } from '@/supabase/functions/_shared/nfe-evento-xml';
import { recusaCancelamento, type DocParaCancelamento } from '@/supabase/functions/_shared/nfe-cancelamento';
import { vereditoConteudo, type DocumentoParaEnvio } from '@/supabase/functions/nfe-emitir/regras';
import { lePedidoXml } from '@/supabase/functions/nfe-xml/regras';
import { acoesDoDocumento } from '@/lib/fiscal/nfe-painel';
import { motivoRecusaConciliacao, motivoRecusaReenvio } from '@/lib/fiscal/nfe-servico';
import type { NfeDocumento } from '@/db/schema/fiscal';
import { xmlEventoDe, type NotaMock } from '../helpers/notaas-mock';

describe('ambiente-nfe', () => {
  it('trava de produção: só o literal "true"', () => {
    expect(producaoAutorizada('true')).toBe(true);
    for (const v of [undefined, null, '', 'TRUE', ' true', 'false', '1', 'sim']) expect(producaoAutorizada(v)).toBe(false);
  });

  it('tpAmb esperado e divergência (nulo nunca diverge)', () => {
    expect(tpAmbEsperado('producao')).toBe(1);
    expect(tpAmbEsperado('homologacao')).toBe(2);
    expect(tpAmbEsperado('xyz')).toBeNull();
    expect(ambienteDiverge('homologacao', 1)).toBe(true);
    expect(ambienteDiverge('producao', 2)).toBe(true);
    expect(ambienteDiverge('producao', 1)).toBe(false);
    expect(ambienteDiverge('homologacao', null)).toBe(false);
    expect(ambienteDiverge('producao', undefined)).toBe(false);
    expect(ehAmbienteNfe('producao') && ehAmbienteNfe('homologacao') && !ehAmbienteNfe('Producao')).toBe(true);
  });

  it('agir em produção exige a trava; homologação, nunca', () => {
    expect(recusaAmbiente('homologacao', false)).toBeNull();
    expect(recusaAmbiente('producao', false)).toBe(PRODUCAO_NAO_AUTORIZADA);
    expect(recusaAmbiente('producao', true)).toBeNull();
    expect(recusaAmbiente('xyz', true)).toMatch(/desconhecido/);
  });
});

describe('Org API da Notaas: ambiente do projeto', () => {
  it('200 com ambiente 1/2 do projeto pedido → ok', () => {
    expect(interpretaProjeto(200, '{"id":"p1","ambiente":1}', null, 'p1')).toEqual({ tipo: 'ok', tpAmb: 1, httpStatus: 200 });
    expect(interpretaProjeto(200, '{"ambiente":2}', null, 'p1')).toEqual({ tipo: 'ok', tpAmb: 2, httpStatus: 200 });
  });

  it('qualquer dúvida é falha (nunca "ok" presumido)', () => {
    expect(interpretaProjeto(200, '{"id":"outro","ambiente":1}', null, 'p1')).toMatchObject({ tipo: 'falha', motivo: 'resposta_inesperada' });
    expect(interpretaProjeto(200, '{"id":"p1","ambiente":"1"}', null, 'p1')).toMatchObject({ tipo: 'falha' });
    expect(interpretaProjeto(200, '{"id":"p1"}', null, 'p1')).toMatchObject({ tipo: 'falha' });
    expect(interpretaProjeto(200, 'não é json', null, 'p1')).toMatchObject({ tipo: 'falha' });
    expect(interpretaProjeto(404, '', null, 'p1')).toMatchObject({ tipo: 'falha', motivo: 'nao_encontrado' });
    expect(interpretaProjeto(500, '', null, 'p1')).toMatchObject({ tipo: 'falha', motivo: 'erro_servidor' });
    expect(interpretaProjeto(429, '', '9', 'p1')).toMatchObject({ tipo: 'falha', retryAfterSegundos: 9 });
  });

  it('401 nunca ecoa o token', () => {
    const r = interpretaProjeto(401, '{"error":{"message":"token ntaas_org_segredo inválido"}}', null, 'p1', ['ntaas_org_segredo']);
    expect(JSON.stringify(r)).not.toContain('segredo');
  });

  it('GET /org/projects/{id} com x-api-key; id inválido nem chama; timeout = falha', async () => {
    const chamadas: Array<{ url: string; chave: string | undefined }> = [];
    const f = (async (url: string, init: RequestInit) => {
      chamadas.push({ url, chave: (init.headers as Record<string, string>)['x-api-key'] });
      return new Response('{"id":"proj_1","ambiente":1}', { status: 200 });
    }) as unknown as typeof fetch;
    expect(await consultarAmbienteNotaas({ baseUrl: 'http://n.local/api/v1/', token: 't', projetoId: 'proj_1', timeoutMs: 1000, fetch: f })).toMatchObject({ tipo: 'ok', tpAmb: 1 });
    expect(chamadas).toEqual([{ url: 'http://n.local/api/v1/org/projects/proj_1', chave: 't' }]);
    expect(await consultarAmbienteNotaas({ baseUrl: 'http://n.local', token: 't', projetoId: '../x', timeoutMs: 1000, fetch: f })).toMatchObject({ tipo: 'falha' });
    expect(chamadas).toHaveLength(1);
    const lento = (((_u: string, init: RequestInit) => new Promise((_, rej) => init.signal!.addEventListener('abort', () => rej(Object.assign(new Error('abort'), { name: 'AbortError' })))))) as unknown as typeof fetch;
    expect(await consultarAmbienteNotaas({ baseUrl: 'http://n.local', token: 't', projetoId: 'p', timeoutMs: 20, fetch: lento })).toMatchObject({ tipo: 'falha', motivo: 'timeout' });
  });
});

describe('XML do evento de cancelamento (procEventoNFe)', () => {
  const nota = (tpAmb: 1 | 2): NotaMock => ({
    invoiceId: 'inv', status: 'cancelled', tpAmb, payload: null, createdAt: '', numero: 7, serie: 1,
    chaveAcesso: '3'.repeat(44), protocolo: '131260000000007', cStat: 100, xMotivo: '', dhRecbto: '', errorMessage: null,
  });
  const doc = { chaveAcesso: '3'.repeat(44), protocolo: '131260000000007', ambiente: 'producao' };
  const le = (xml: string) => {
    const r = resumeProcEvento(xml);
    if (r.tipo !== 'ok') throw new Error(r.motivo);
    return r.resumo;
  };

  it('o cancelamento desta nota, registrado pela SEFAZ: confere', () => {
    const r = le(xmlEventoDe(nota(1)));
    expect(r).toMatchObject({ chave: doc.chaveAcesso, tpEvento: '110111', tpAmb: 1, cStat: 135, protocoloEvento: '135260000000999', protocoloAutorizacao: doc.protocolo });
    expect(confereEvento(r, doc)).toEqual([]);
    expect(confereEvento(le(xmlEventoDe(nota(1), { cStat: 155 })), doc)).toEqual([]);
  });

  it('outra chave, outro protocolo de autorização, ambiente trocado ou evento não registrado: divergente', () => {
    expect(confereEvento(le(xmlEventoDe(nota(1), { chave: '4'.repeat(44) })), doc)).toContain('chave');
    expect(confereEvento(le(xmlEventoDe(nota(1), { protocoloAutorizacao: '1' })), doc)).toContain('protocolo_autorizacao');
    expect(confereEvento(le(xmlEventoDe(nota(2))), doc)).toContain('ambiente');
    expect(confereEvento(le(xmlEventoDe(nota(1), { cStat: 573 })), doc)).toContain('cstat');
    expect(confereEvento(le(xmlEventoDe(nota(2))), { ...doc, ambiente: 'homologacao' })).toEqual([]);
  });

  it('raiz errada, mal formado ou com DOCTYPE: inválido', () => {
    expect(resumeProcEvento(xmlEventoDe(nota(1), { raiz: 'envEvento' }))).toMatchObject({ tipo: 'invalido' });
    expect(resumeProcEvento('<procEventoNFe><evento>')).toMatchObject({ tipo: 'invalido' });
    expect(resumeProcEvento(`<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>${xmlEventoDe(nota(1))}`)).toMatchObject({ tipo: 'invalido' });
  });
});

describe('nfe-emitir: veredito com produção', () => {
  const HASH = 'a'.repeat(64);
  const doc = (ambiente: string): DocumentoParaEnvio => ({
    id: 'd', origem_tipo: 'venda', ambiente, status: 'submitting', payload_envio: {}, payload_hash: HASH,
    envio_iniciado_em: new Date(), envio_processando_em: null, envio_incerto: false, invoice_id: null,
  });

  it('documento e configuração no MESMO ambiente; produção só com a trava; divergência pendente barra', () => {
    expect(vereditoConteudo(doc('producao'), { ambiente: 'producao' }, HASH, true)).toMatchObject({ codigo: 'EDGE_PRODUCAO_NAO_AUTORIZADA' });
    expect(vereditoConteudo(doc('producao'), { ambiente: 'producao' }, HASH, true, { producaoLiberada: true, divergenciaPendente: false })).toEqual({ acao: 'enviar' });
    expect(vereditoConteudo(doc('producao'), { ambiente: 'homologacao' }, HASH, true, { producaoLiberada: true, divergenciaPendente: false })).toMatchObject({ codigo: 'EDGE_AMBIENTE' });
    expect(vereditoConteudo(doc('homologacao'), { ambiente: 'producao' }, HASH, true, { producaoLiberada: true, divergenciaPendente: false })).toMatchObject({ codigo: 'EDGE_AMBIENTE' });
    expect(vereditoConteudo(doc('homologacao'), { ambiente: 'homologacao' }, HASH, true, { producaoLiberada: false, divergenciaPendente: true })).toMatchObject({ codigo: 'EDGE_AMBIENTE_DIVERGENTE' });
    expect(vereditoConteudo(doc('xyz'), { ambiente: 'xyz' }, HASH, true)).toMatchObject({ codigo: 'EDGE_AMBIENTE' });
  });
});

describe('cancelamento e corpo da nfe-xml', () => {
  const agora = Date.now();
  const doc = (ambiente: string): DocParaCancelamento => ({
    status: 'issued', ambiente, invoiceId: 'inv', chaveAcesso: '3'.repeat(44), emitidaEm: new Date(agora - 60_000), cancelamentoSolicitadoEm: null,
  });

  it('produção só com a trava; homologação como antes', () => {
    expect(recusaCancelamento(doc('producao'), agora)).toMatchObject({ codigo: 'ambiente', mensagem: PRODUCAO_NAO_AUTORIZADA });
    expect(recusaCancelamento(doc('producao'), agora, true)).toBeNull();
    expect(recusaCancelamento(doc('homologacao'), agora)).toBeNull();
  });

  it('nfe-xml aceita { documentoId } ou { documentoId, tipo: "cancelamento" } e mais nada', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    expect(lePedidoXml({ documentoId: id })).toEqual({ documentoId: id, tipo: 'autorizado' });
    expect(lePedidoXml({ documentoId: id.toUpperCase(), tipo: 'cancelamento' })).toEqual({ documentoId: id, tipo: 'cancelamento' });
    expect(lePedidoXml({ documentoId: id, tipo: 'cce' })).toBeNull();
    expect(lePedidoXml({ documentoId: id, tipo: 'cancelamento', x: 1 })).toBeNull();
    expect(lePedidoXml({ documentoId: 'x', tipo: 'cancelamento' })).toBeNull();
  });
});

describe('painel: ações para documento de produção', () => {
  const doc = (extra: Partial<NfeDocumento> = {}) => ({
    id: 'd', ambiente: 'producao', status: 'issued', invoiceId: 'inv', chaveAcesso: '3'.repeat(44), tentativa: 1,
    envioIniciadoEm: new Date(), envioProcessandoEm: null, envioIncerto: false, emitidaEm: new Date(Date.now() - 60_000),
    cancelamentoSolicitadoEm: null, ...extra,
  }) as NfeDocumento;
  const base = { gatewayModo: 'edge' as const, podeConciliar: true, emissaoAutorizada: true, cancelamentoAutorizado: true, ultima: true, ativoNaVenda: false };

  it('consultar, DANFE e XML não dependem da trava (a nota existe); cancelar, sim', () => {
    const sem = acoesDoDocumento(doc(), base);
    expect(sem.consultarStatus.permitido).toBe(true);
    expect(sem.arquivos.permitido).toBe(true);
    expect(sem.cancelar).toEqual({ permitido: false, motivo: PRODUCAO_NAO_AUTORIZADA });
    expect(acoesDoDocumento(doc(), { ...base, producaoAutorizada: true }).cancelar.permitido).toBe(true);
  });

  it('XML do cancelamento só para nota cancelada', () => {
    expect(acoesDoDocumento(doc(), base).xmlCancelamento.permitido).toBe(false);
    expect(acoesDoDocumento(doc({ status: 'cancelled' }), base).xmlCancelamento.permitido).toBe(true);
  });

  it('reenviar com a configuração em produção exige produção liberada dos dois lados', () => {
    const erro = doc({ status: 'error', ambiente: 'homologacao', invoiceId: null });
    expect(motivoRecusaReenvio(erro)).toBeNull();
    expect(acoesDoDocumento(erro, { ...base, ambienteAtivo: 'producao' }).reenviar).toEqual({ permitido: false, motivo: PRODUCAO_NAO_AUTORIZADA });
    expect(acoesDoDocumento(erro, { ...base, ambienteAtivo: 'producao', producaoLiberada: true }).reenviar.permitido).toBe(true);
    expect(acoesDoDocumento(erro, { ...base, ambienteAtivo: 'homologacao' }).reenviar.permitido).toBe(true);
  });

  it('conciliar em produção exige a trava do Worker', () => {
    const incerto = doc({ status: 'submitting', invoiceId: null, envioIncerto: true });
    expect(motivoRecusaConciliacao(incerto)).toBe(PRODUCAO_NAO_AUTORIZADA);
    expect(motivoRecusaConciliacao(incerto, true)).toBeNull();
  });
});
