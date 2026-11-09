// @vitest-environment node
//
// E4.2 — partes puras, sem banco nem Deno: regra única de estado
// (_shared/nfe-estado.ts), leitura do GET status da Notaas e evidência da
// conciliação. As mesmas funções rodam nas Edges e no Next.

import { describe, it, expect } from 'vitest';
import {
  STATUS_NFE as STATUS_EDGE,
  decideTransicao,
  planejaInforme,
  situacaoDocumento,
  LIMITE_EXECUCAO_EDGE_MS,
  type DocumentoParaInforme,
  type InformeNotaas,
} from '@/supabase/functions/_shared/nfe-estado';
import { STATUS_NFE } from '@/db/schema/fiscal';
import { interpretaStatus, type StatusNotaasOk } from '@/supabase/functions/_shared/notaas';
import { confereEvidencia, lePedidoConciliacao } from '@/supabase/functions/nfe-conciliar/regras';
import { decideTransicao as decideNext } from '@/lib/fiscal/nfe-status';

const CHAVE = '31260911444777000161550010000000421000000420';
const doc = (extra: Partial<DocumentoParaInforme> = {}): DocumentoParaInforme => ({
  status: 'queued', ambiente: 'homologacao', envioIncerto: false, envioProcessandoEm: null,
  numero: null, serie: null, chaveAcesso: null, protocolo: null, codigoStatus: null, motivo: null,
  emitidaEm: null, valorTotal: '1480.00', valorProdutos: '1480.00', valorTributos: null, tpAmb: null, tpAmbConhecido: 2, ...extra,
});
const issued = (extra: Partial<InformeNotaas> = {}): InformeNotaas => ({
  origem: 'status', status: 'issued', tpAmb: 2, numero: 42, serie: 1, chaveAcesso: CHAVE, protocolo: '131260000000042',
  codigoStatus: 100, motivo: 'Autorizado o uso da NF-e', dataAutorizacao: '2026-09-28T12:01:02-03:00', valorTotal: 1480, ...extra,
});

describe('máquina de estados única (Edge = Next)', () => {
  it('a tabela é a mesma: Next reexporta a das Edges; status iguais aos do schema', () => {
    expect([...STATUS_EDGE]).toEqual([...STATUS_NFE]);
    for (const a of STATUS_NFE) for (const b of STATUS_NFE) expect(decideNext(a, b)).toBe(decideTransicao(a, b));
  });
  it('issued nunca regride; cancelled/inutilized são finais', () => {
    for (const s of ['submitting', 'queued', 'processing', 'error', 'inutilized'] as const) expect(decideTransicao('issued', s)).toBe('ignorar');
    for (const s of STATUS_NFE) {
      if (s !== 'cancelled') expect(decideTransicao('cancelled', s)).toBe('ignorar');
      if (s !== 'inutilized') expect(decideTransicao('inutilized', s)).toBe('ignorar');
    }
  });
});

describe('planejaInforme', () => {
  it('autorização: grava todos os campos disponíveis e confirma a configuração', () => {
    const p = planejaInforme(doc(), issued());
    expect(p).toMatchObject({ decisao: 'aplicar', statusFinal: 'issued', evento: 'NFE_STATUS_ATUALIZADO', autorizacaoConfirmada: true });
    expect(p.mudanca).toMatchObject({
      status: 'issued', numero: 42, serie: 1, chaveAcesso: CHAVE, protocolo: '131260000000042', codigoStatus: 100,
      motivo: 'Autorizado o uso da NF-e', emitidaEm: '2026-09-28T15:01:02.000Z',
    });
  });

  it('mesmo informe de novo: igual, sem mudança e sem evento (nada de auditoria duplicada)', () => {
    // tpAmb: 2 — a primeira aplicação já gravou o ambiente (6D.10)
    const d = doc({ status: 'issued', numero: 42, serie: 1, chaveAcesso: CHAVE, protocolo: '131260000000042', codigoStatus: 100, motivo: 'Autorizado o uso da NF-e', emitidaEm: '2026-09-28T15:01:02.000Z', valorTributos: '0.00', tpAmb: 2 });
    const p = planejaInforme(d, issued({ valorTributos: 0 }));
    expect(p).toMatchObject({ decisao: 'igual', mudanca: {}, evento: null, divergencias: [] });
  });

  it('webhook (sem número/série) e depois status completa só o que falta', () => {
    const d = doc({ status: 'issued', chaveAcesso: CHAVE, protocolo: '131260000000042', codigoStatus: 100, motivo: 'Autorizado o uso da NF-e', emitidaEm: '2026-09-28T15:01:02.000Z' });
    const p = planejaInforme(d, issued());
    expect(p).toMatchObject({ decisao: 'igual', evento: 'NFE_DADOS_FISCAIS_COMPLEMENTADOS', mudanca: { numero: 42, serie: 1 } });
    expect(p.mudanca).not.toHaveProperty('status');
    expect(p.mudanca).not.toHaveProperty('chaveAcesso');
  });

  it('dados divergentes não sobrescrevem (chave, protocolo, data)', () => {
    const d = doc({ status: 'issued', chaveAcesso: CHAVE, protocolo: '1', emitidaEm: '2026-01-01T00:00:00.000Z', codigoStatus: 100 });
    const p = planejaInforme(d, issued({ chaveAcesso: CHAVE.replace(/0$/, '9'), protocolo: '2' }));
    expect(p.divergencias.sort()).toEqual(['chaveAcesso', 'emitidaEm', 'protocolo']);
    expect(p.mudanca).not.toHaveProperty('chaveAcesso');
    expect(p.mudanca).not.toHaveProperty('protocolo');
    expect(p.avisos.map((a) => a.codigo)).toContain('DADOS_DIVERGENTES');
  });

  it('resposta antiga (processing depois de issued) é ignorada', () => {
    const p = planejaInforme(doc({ status: 'issued' }), { origem: 'status', status: 'processing', tpAmb: 2 });
    expect(p).toMatchObject({ decisao: 'ignorar', mudanca: {}, evento: null, statusFinal: 'issued' });
  });

  it('configuracao_validada: nunca sem autorização comprovada em homologação', () => {
    for (const status of ['queued', 'processing', 'error'] as const) {
      expect(planejaInforme(doc(), { origem: 'status', status, tpAmb: 2 }).autorizacaoConfirmada).toBe(false);
    }
    expect(planejaInforme(doc(), issued({ tpAmb: 1 })).autorizacaoConfirmada).toBe(false);
    expect(planejaInforme(doc({ tpAmbConhecido: null }), issued({ tpAmb: null })).autorizacaoConfirmada).toBe(false);
    expect(planejaInforme(doc(), issued({ codigoStatus: 204 })).autorizacaoConfirmada).toBe(false);
    expect(planejaInforme(doc(), issued({ chaveAcesso: null })).autorizacaoConfirmada).toBe(false);
    // webhook sem tpAmb: vale o tpAmb 2 do 202 da emissão
    expect(planejaInforme(doc(), issued({ origem: 'webhook', tpAmb: null })).autorizacaoConfirmada).toBe(true);
    // Etapa 9: produção é aplicada; a validação exige o tpAmb de produção (1).
    expect(planejaInforme(doc({ ambiente: 'producao', tpAmbConhecido: null }), issued({ tpAmb: 2 }))).toMatchObject({ decisao: 'aplicar', alertaAmbiente: true, autorizacaoConfirmada: false });
    expect(planejaInforme(doc({ ambiente: 'producao', tpAmbConhecido: null }), issued({ tpAmb: 1 }))).toMatchObject({ decisao: 'aplicar', alertaAmbiente: false, autorizacaoConfirmada: true });
    expect(planejaInforme(doc({ ambiente: 'xyz' }), issued())).toMatchObject({ decisao: 'recusar', autorizacaoConfirmada: false });
  });

  it('Etapa 9 — documento de produção com tpAmb 2: aplica o fato, alerta (homologação) e não valida', () => {
    const p = planejaInforme(doc({ ambiente: 'producao', tpAmbConhecido: null }), issued({ tpAmb: 2 }));
    expect(p.avisos.map((a) => a.codigo)).toContain('ALERTA_AMBIENTE_HOMOLOGACAO');
    expect(p.avisos.map((a) => a.codigo)).not.toContain('ALERTA_AMBIENTE_PRODUCAO');
    expect(p.mudanca.tpAmb).toBe(2);
  });

  describe('6D.10 — tpAmb: 1 produção, 2 homologação, null não informado', () => {
    it('tpAmb nulo nunca alerta e não grava nada', () => {
      for (const origem of ['status', 'webhook'] as const) {
        const p = planejaInforme(doc({ tpAmbConhecido: null }), issued({ origem, tpAmb: null }));
        expect(p.alertaAmbiente).toBe(false);
        expect(p.avisos.map((a) => a.codigo)).not.toContain('ALERTA_AMBIENTE_PRODUCAO');
        expect(p.mudanca.tpAmb).toBeUndefined();
      }
    });

    it('consulta de status com tpAmb 2 grava tp_amb, inclusive em nota já autorizada (complemento auditado)', () => {
      expect(planejaInforme(doc(), issued({ tpAmb: 2 })).mudanca.tpAmb).toBe(2);
      const jaAutorizada = doc({ status: 'issued', chaveAcesso: issued().chaveAcesso!, protocolo: issued().protocolo!, codigoStatus: 100, numero: 1, serie: 1 });
      const p = planejaInforme(jaAutorizada, issued({ tpAmb: 2, numero: 1, serie: 1 }));
      expect(p).toMatchObject({ decisao: 'igual', mudanca: { tpAmb: 2 }, evento: 'NFE_DADOS_FISCAIS_COMPLEMENTADOS', alertaAmbiente: false });
    });

    it('gravado uma vez: mesmo valor não muda nada; valor diferente vira divergência (e tpAmb 1 alerta)', () => {
      expect(planejaInforme(doc({ tpAmb: 2 }), issued({ tpAmb: 2 })).mudanca.tpAmb).toBeUndefined();
      const p = planejaInforme(doc({ tpAmb: 2 }), issued({ tpAmb: 1 }));
      expect(p.mudanca.tpAmb).toBeUndefined();
      expect(p.divergencias).toContain('tpAmb');
      expect(p.alertaAmbiente).toBe(true);
    });

    it('autorização comprovada usa o tp_amb gravado quando o informe não traz', () => {
      const p = planejaInforme(doc({ tpAmb: 2, tpAmbConhecido: null }), issued({ origem: 'webhook', tpAmb: null }));
      expect(p.autorizacaoConfirmada).toBe(true);
    });
  });

  it('tpAmb 1: aplica o fato (a nota existe), mas alerta e não valida', () => {
    const p = planejaInforme(doc(), issued({ tpAmb: 1 }));
    expect(p).toMatchObject({ decisao: 'aplicar', alertaAmbiente: true, autorizacaoConfirmada: false });
    expect(p.avisos.map((a) => a.codigo)).toContain('ALERTA_AMBIENTE_PRODUCAO');
  });

  it('com resultado da Notaas, incerteza e marcador de processamento são resolvidos', () => {
    const p = planejaInforme(doc({ envioIncerto: true, envioProcessandoEm: new Date() }), { origem: 'status', status: 'queued', tpAmb: 2 });
    expect(p.mudanca).toMatchObject({ envioIncerto: false, liberaProcessamento: true });
  });

  it('error: grava cStat/xMotivo e detalhes; issued depois substitui o cStat', () => {
    const e = planejaInforme(doc(), { origem: 'webhook', status: 'error', tpAmb: 2, codigoStatus: 225, motivo: 'Rejeição', mensagemErro: 'x' });
    expect(e).toMatchObject({ evento: 'NFE_ERRO', mudanca: { status: 'error', codigoStatus: 225, erroDetalhes: { origem: 'webhook', codigoStatus: 225 } } });
    const i = planejaInforme(doc({ status: 'error', codigoStatus: 225, motivo: 'Rejeição' }), issued());
    expect(i.mudanca).toMatchObject({ status: 'issued', codigoStatus: 100, motivo: 'Autorizado o uso da NF-e' });
  });

  it('texto externo é limpo: chave da Notaas, controle, tamanho', () => {
    const p = planejaInforme(doc(), issued({ motivo: `ok ntaas_SEGREDO123 \u0000\u0007${'x'.repeat(900)}` }));
    expect(p.mudanca.motivo).not.toContain('SEGREDO123');
    expect(p.mudanca.motivo).not.toMatch(/[\u0000\u0007]/);
    expect(p.mudanca.motivo!.length).toBeLessThanOrEqual(500);
  });
});

describe('situação derivada', () => {
  const base = { status: 'submitting', invoiceId: null, envioIniciadoEm: null, envioProcessandoEm: null, envioIncerto: false };
  const agora = Date.parse('2026-09-28T12:00:00Z');
  it('marcador recente → em processamento; antigo → conciliação (nunca reenvio)', () => {
    const recente = new Date(agora - 60_000);
    const antigo = new Date(agora - LIMITE_EXECUCAO_EDGE_MS - 1);
    expect(situacaoDocumento({ ...base, envioIniciadoEm: recente, envioProcessandoEm: recente }, agora)).toBe('EM_PROCESSAMENTO_OU_CONCILIACAO');
    expect(situacaoDocumento({ ...base, envioIniciadoEm: antigo, envioProcessandoEm: antigo }, agora)).toBe('CONCILIACAO_NECESSARIA');
    expect(situacaoDocumento({ ...base, envioIniciadoEm: recente, envioIncerto: true }, agora)).toBe('CONCILIACAO_NECESSARIA');
    expect(situacaoDocumento(base, agora)).toBe('AGUARDANDO_ENVIO');
    expect(situacaoDocumento({ ...base, status: 'error' }, agora)).toBe('ERRO_CONFIRMADO');
    expect(situacaoDocumento({ ...base, status: 'issued' }, agora)).toBe('AUTORIZADA');
  });
});

describe('GET status da Notaas (interpretaStatus)', () => {
  const INV = '00000000-0000-4000-9000-000000000042';
  const corpo = (extra: Record<string, unknown> = {}) => JSON.stringify({
    invoiceId: INV, status: 'issued', modelo: 55, tpAmb: 2, nNf: 42, serie: 1, chaveAcesso: CHAVE, nProt: '131260000000042',
    cStat: 100, xMotivo: 'Autorizado o uso da NF-e', dhRecbto: '2026-09-28T12:01:02-03:00', vNf: 1480, destCpfCnpj: '11.222.333/0001-81',
    createdAt: '2026-09-28T15:00:00.000Z', ...extra,
  });

  it('200 issued: lê os dois formatos de nome da documentação', () => {
    expect(interpretaStatus(200, corpo(), null, INV)).toMatchObject({
      tipo: 'ok', status: 'issued', numero: 42, serie: 1, chaveAcesso: CHAVE, protocolo: '131260000000042', codigoStatus: 100,
      dataAutorizacao: '2026-09-28T15:01:02.000Z', valorTotal: 1480, destCpfCnpj: '11222333000181', modelo: 55, tpAmb: 2,
    });
  });

  it('falhas e respostas fora do contrato nunca viram ok', () => {
    expect(interpretaStatus(404, '', null, INV)).toEqual({ tipo: 'nao_encontrada', httpStatus: 404 });
    expect(interpretaStatus(401, '{"error":{"message":"x-api-key ntaas_abc"}}', null, INV)).toMatchObject({ tipo: 'falha', motivo: 'recusada', mensagem: expect.not.stringContaining('ntaas_abc') });
    expect(interpretaStatus(403, '', null, INV)).toMatchObject({ tipo: 'falha', motivo: 'recusada' });
    expect(interpretaStatus(429, '', '12', INV)).toMatchObject({ tipo: 'falha', motivo: 'recusada', retryAfterSegundos: 12 });
    expect(interpretaStatus(500, '', null, INV)).toMatchObject({ tipo: 'falha', motivo: 'erro_servidor' });
    expect(interpretaStatus(503, 'x', null, INV)).toMatchObject({ tipo: 'falha', motivo: 'erro_servidor' });
    expect(interpretaStatus(200, '{"status": "issued", ', null, INV)).toMatchObject({ tipo: 'falha', motivo: 'resposta_inesperada' });
    expect(interpretaStatus(200, '[]', null, INV)).toMatchObject({ tipo: 'falha', motivo: 'resposta_inesperada' });
    expect(interpretaStatus(200, corpo({ status: 'autorizada' }), null, INV)).toMatchObject({ tipo: 'falha' });
    expect(interpretaStatus(200, corpo({ invoiceId: 'outra' }), null, INV)).toMatchObject({ tipo: 'falha' });
    expect(interpretaStatus(200, corpo({ chaveAcesso: '123' }), null, INV)).toMatchObject({ tipo: 'falha' }); // issued sem chave legível
  });

  it('queued/processing/error não exigem chave', () => {
    expect(interpretaStatus(200, JSON.stringify({ invoiceId: INV, status: 'processing', tpAmb: 2 }), null, INV)).toMatchObject({ tipo: 'ok', status: 'processing' });
    expect(interpretaStatus(200, JSON.stringify({ status: 'error', cStat: 225, xMotivo: 'Rejeição', errorMessage: 'schema' }), null, INV))
      .toMatchObject({ tipo: 'ok', status: 'error', codigoStatus: 225, mensagemErro: 'schema' });
  });
});

describe('conciliação: pedido e evidência', () => {
  const pedido = { documentoId: '00000000-0000-4000-8000-000000000001', invoiceId: '00000000-0000-4000-9000-000000000042', motivo: 'achei no painel', usuarioId: 'u1' };
  it('pedido exato; campo a mais, faltando ou inválido → recusado', () => {
    expect(lePedidoConciliacao(pedido)).toMatchObject(pedido);
    expect(lePedidoConciliacao({ ...pedido, status: 'issued' })).toBeNull();
    expect(lePedidoConciliacao({ ...pedido, chaveAcesso: CHAVE })).toBeNull();
    expect(lePedidoConciliacao({ ...pedido, motivo: '   ' })).toBeNull();
    expect(lePedidoConciliacao({ ...pedido, invoiceId: '../x' })).toBeNull();
    expect(lePedidoConciliacao({ documentoId: pedido.documentoId, invoiceId: pedido.invoiceId })).toBeNull();
  });

  const docC = {
    id: 'd', status: 'submitting', ambiente: 'homologacao', invoiceId: null, envioIncerto: true,
    envioIniciadoEm: new Date('2026-09-28T15:00:00Z'), envioProcessandoEm: null, destinatarioDocumento: '11222333000181', valorTotal: '1480.00',
  };
  const nota = (extra: Partial<StatusNotaasOk> = {}): StatusNotaasOk => ({
    tipo: 'ok', httpStatus: 200, invoiceId: 'x', status: 'issued', tpAmb: 2, modelo: 55, criadaEm: '2026-09-28T15:00:01.000Z',
    destCpfCnpj: '11222333000181', valorTotal: 1480, chaveAcesso: CHAVE, ...extra,
  });
  it('confere destinatário, valor, modelo, ambiente, status e janela de criação', () => {
    expect(confereEvidencia(docC, nota())).toEqual([]);
    expect(confereEvidencia(docC, nota({ destCpfCnpj: '99999999000199' }))).toEqual(['destinatario']);
    expect(confereEvidencia(docC, nota({ valorTotal: 1480.01 }))).toEqual(['valor_total']);
    expect(confereEvidencia(docC, nota({ tpAmb: 1 }))).toEqual(['ambiente']);
    expect(confereEvidencia(docC, nota({ modelo: 65 }))).toEqual(['modelo']);
    expect(confereEvidencia(docC, nota({ status: 'queued' }))).toEqual(['status_queued']);
    expect(confereEvidencia(docC, nota({ criadaEm: '2026-09-27T15:00:00.000Z' }))).toEqual(['data_criacao']);
    expect(confereEvidencia(docC, nota({ criadaEm: null }))).toEqual(['data_criacao']);
  });
});
