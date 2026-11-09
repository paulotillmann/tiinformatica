// Servidor HTTP que finge ser a Notaas, em 127.0.0.1 (porta aleatória).
//
//   POST /api/v1/nfe/emitir                   conforme `cenario`; cada chamada
//                                             entra em `chamadas` — é a prova de
//                                             "uma única emissão" nos testes;
//   GET  /api/v1/nfe/invoices/{id}/status     conforme `cenarioStatus`; cada
//                                             consulta entra em `consultas`.
//   GET  /api/v1/nfe/invoices/{id}/xml        conforme `cenarioXml`: nfeProc
//                                             SINTÉTICO montado da nota do mock;
//                                             cada pedido entra em `pedidosXml`.
//   POST /api/v1/nfe/cancelar                 conforme `cenarioCancelamento`;
//                                             cada pedido entra em
//                                             `pedidosCancelamento`. 202 NÃO
//                                             cancela: o teste confirma com
//                                             muda(id, 'cancelled') (a SEFAZ).
//   GET  /api/v1/nfe/invoices/{id}/xml?type=cancel
//                                             procEventoNFe SINTÉTICO do
//                                             cancelamento (só nota cancelled),
//                                             conforme `cenarioXmlEvento`.
//   GET  /api/v1/org/projects/{id}            Org API (Etapa 9): devolve o
//                                             `ambienteProjeto` (1 produção,
//                                             2 homologação), conforme
//                                             `cenarioOrg`; cada pedido entra
//                                             em `pedidosOrg`.
//
// `ambienteProjeto` também é o tpAmb das notas criadas pelo cenário '202'.
//
// Cada 202 cria uma nota em `notas` (status queued, com o payload recebido).
// O teste faz a nota andar (autoriza/rejeita/muda) e monta entregas de
// webhook no formato da Notaas (entregaWebhook). Formato das respostas conforme
// docs.notaas.com.br/docs/nfe/endpoints e /docs/nfe/webhooks.
//
// Nada aqui é a Notaas de verdade; nenhum dado sai da máquina.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type CenarioNotaas =
  | '202'
  | '202_tpamb1'
  | '202_sem_tpamb'
  | '202_sem_invoice'
  | '202_invoice_fixo'
  | '400'
  | '401'
  | '403'
  | '422'
  | '429'
  | '500'
  | '503'
  | 'timeout'
  | 'json_invalido';

export type CenarioStatus =
  | 'normal'
  | '401'
  | '403'
  | '404'
  | '429'
  | '500'
  | '503'
  | 'timeout'
  | 'json_invalido'
  | 'incompleto'
  | 'outro_invoice';

export type CenarioXml =
  | 'normal'
  | '401'
  | '404'
  | '409'
  | '429'
  | '500'
  | 'timeout'
  | 'json'
  | 'mal_formado'
  | 'doctype'
  | 'sem_protocolo'
  | 'outra_chave'
  | 'tpamb1'
  | 'valor_diferente';

export type CenarioCancelamento = 'normal' | '422_prazo' | '422_estado' | '404' | '401' | '429' | '500' | 'timeout';

export type CenarioXmlEvento = 'normal' | '404' | '409' | 'outra_chave' | 'outro_protocolo' | 'tpamb_trocado' | 'cstat_rejeitado' | 'raiz_errada';

export type CenarioOrg = 'normal' | '401' | '404' | '500' | 'sem_ambiente' | 'timeout';

export const PROJETO_ID = 'proj_teste_0001';

export interface PedidoCancelamentoMock { invoiceId: unknown; motivo: unknown; temApiKey: boolean; chaves: string[] }

export type StatusNota = 'queued' | 'processing' | 'issued' | 'error' | 'cancelled' | 'inutilized';

export interface ChamadaRecebida {
  metodo: string;
  caminho: string;
  temApiKey: boolean;
  apiKey: string | null;
  corpo: string;
  contentType: string | null;
}

export interface NotaMock {
  invoiceId: string;
  status: StatusNota;
  tpAmb: 1 | 2;
  payload: Record<string, unknown> | null;
  createdAt: string;
  numero: number | null;
  serie: number;
  chaveAcesso: string | null;
  protocolo: string | null;
  cStat: number | null;
  xMotivo: string | null;
  dhRecbto: string | null;
  errorMessage: string | null;
  /** Sobrescreve campos da resposta de status (ex.: destinatário diferente). */
  extra?: Record<string, unknown>;
}

export interface NotaasMock {
  baseUrl: string;
  chamadas: ChamadaRecebida[];
  consultas: string[];
  cenario: CenarioNotaas;
  cenarioStatus: CenarioStatus;
  cenarioXml: CenarioXml;
  /** invoiceIds pedidos em GET /xml, em ordem. */
  pedidosXml: string[];
  cenarioCancelamento: CenarioCancelamento;
  /** Corpos recebidos em POST /nfe/cancelar, em ordem. */
  pedidosCancelamento: PedidoCancelamentoMock[];
  cenarioXmlEvento: CenarioXmlEvento;
  /** invoiceIds pedidos em GET /xml?type=cancel, em ordem. */
  pedidosXmlEvento: string[];
  /** Ambiente do projeto na "Notaas": 1 produção, 2 homologação (padrão). */
  ambienteProjeto: 1 | 2;
  cenarioOrg: CenarioOrg;
  /** Pedidos à Org API: id do projeto e token recebido. */
  pedidosOrg: Array<{ projetoId: string; token: string | null }>;
  /** Atraso antes de responder à emissão (ms). */
  atrasoMs: number;
  /** Atraso antes de responder ao status (ms). */
  atrasoStatusMs: number;
  /** Chamado assim que uma emissão chega (antes de responder). */
  aoReceber: ((c: ChamadaRecebida) => void) | null;
  /** Chamado assim que uma consulta de status chega (antes de responder). */
  aoConsultar: ((invoiceId: string) => void) | null;
  /** Respostas de status forçadas, consumidas em ordem (simula resposta antiga). */
  filaStatus: StatusNota[];
  notas: Map<string, NotaMock>;
  /** Último invoiceId criado por um 202. */
  ultimoInvoice(): string;
  /** dhRecbto padrão: 28/09/2026 (fora do prazo de cancelamento); passe outra para testar dentro dele. */
  autoriza(invoiceId: string, dhRecbto?: string): NotaMock;
  rejeita(invoiceId: string): NotaMock;
  muda(invoiceId: string, status: StatusNota): NotaMock;
  /** Nota que existe na Notaas sem ter vindo de uma emissão deste teste. */
  criaNotaExterna(dados: Partial<NotaMock>): NotaMock;
  /** Corpo de webhook no formato da Notaas para a nota. */
  entregaWebhook(invoiceId: string, evento: 'nfe.issued' | 'nfe.error' | 'nfe.cancelled', deliveryId?: string): Record<string, unknown>;
  reinicia(cenario?: CenarioNotaas): void;
  encerrar(): Promise<void>;
}

export const INVOICE_FIXO = '00000000-0000-4000-9000-00000000f1f0';
let seq = 0;
let seqNumero = 0;

function responde(res: ServerResponse, status: number, corpo: unknown, headers: Record<string, string> = {}) {
  const texto = typeof corpo === 'string' ? corpo : JSON.stringify(corpo);
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(texto);
}

/** 44 dígitos, única por nota: UF 31, AAMM, CNPJ do emitente de teste, modelo 55, série, número. */
function chaveDe(serie: number, numero: number): string {
  return `312609114447770001615${'5'}${String(serie).padStart(3, '0')}${String(numero).padStart(9, '0')}1${String(numero).padStart(8, '0')}0`;
}

/** nfeProc sintético (layout 4.00) com os dados da nota do mock — nada real. */
export function xmlDe(n: NotaMock, ajuste: { chave?: string; tpAmb?: number; vNF?: string; semProtocolo?: boolean } = {}): string {
  const chave = ajuste.chave ?? n.chaveAcesso ?? '';
  const tpAmb = ajuste.tpAmb ?? n.tpAmb;
  const dest = (n.payload?.dest as { cnpj?: string; cpf?: string } | undefined) ?? {};
  const doc = dest.cnpj ? `<CNPJ>${dest.cnpj}</CNPJ>` : dest.cpf ? `<CPF>${dest.cpf}</CPF>` : '';
  const vNF = ajuste.vNF ?? reais(n.payload).toFixed(2);
  const prot = ajuste.semProtocolo ? '' :
    `<protNFe versao="4.00"><infProt Id="ID${n.protocolo}"><tpAmb>${tpAmb}</tpAmb><verAplic>SVRS-MOCK</verAplic>` +
    `<chNFe>${chave}</chNFe><dhRecbto>${n.dhRecbto}</dhRecbto><nProt>${n.protocolo}</nProt><digVal>bW9jaw==</digVal>` +
    `<cStat>${n.cStat}</cStat><xMotivo>${n.xMotivo}</xMotivo></infProt></protNFe>`;
  return `<?xml version="1.0" encoding="UTF-8"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">` +
    `<NFe xmlns="http://www.portalfiscal.inf.br/nfe"><infNFe Id="NFe${chave}" versao="4.00">` +
    `<ide><cUF>31</cUF><natOp>VENDA DE MERCADORIA</natOp><mod>55</mod><serie>${n.serie}</serie><nNF>${n.numero}</nNF>` +
    `<dhEmi>2026-09-28T12:00:00-03:00</dhEmi><tpNF>1</tpNF><tpAmb>${tpAmb}</tpAmb></ide>` +
    `<emit><CNPJ>11444777000161</CNPJ><xNome>EMITENTE DE TESTE &amp; CIA</xNome></emit>` +
    `<dest>${doc}<xNome>NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL</xNome></dest>` +
    `<det nItem="1"><prod><cProd>1</cProd><xProd>ITEM DE TESTE</xProd></prod></det>` +
    `<total><ICMSTot><vProd>${vNF}</vProd><vNF>${vNF}</vNF></ICMSTot></total>` +
    `</infNFe><Signature xmlns="http://www.w3.org/2000/09/xmldsig#"><SignatureValue>bW9jaw==</SignatureValue></Signature></NFe>` +
    prot + `</nfeProc>`;
}

/** procEventoNFe SINTÉTICO do cancelamento da nota do mock — nada real. */
export function xmlEventoDe(
  n: NotaMock,
  ajuste: { chave?: string; protocoloAutorizacao?: string; tpAmb?: number; cStat?: number; raiz?: string } = {},
): string {
  const chave = ajuste.chave ?? n.chaveAcesso ?? '';
  const tpAmb = ajuste.tpAmb ?? n.tpAmb;
  const raiz = ajuste.raiz ?? 'procEventoNFe';
  const cStat = ajuste.cStat ?? 135;
  return `<?xml version="1.0" encoding="UTF-8"?><${raiz} xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00">` +
    `<evento versao="1.00"><infEvento Id="ID110111${chave}01"><cOrgao>31</cOrgao><tpAmb>${tpAmb}</tpAmb>` +
    `<CNPJ>11444777000161</CNPJ><chNFe>${chave}</chNFe><dhEvento>2026-11-10T10:00:00-03:00</dhEvento>` +
    `<tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento><verEvento>1.00</verEvento>` +
    `<detEvento versao="1.00"><descEvento>Cancelamento</descEvento><nProt>${ajuste.protocoloAutorizacao ?? n.protocolo}</nProt>` +
    `<xJust>Venda desfeita a pedido do cliente</xJust></detEvento></infEvento>` +
    `<Signature xmlns="http://www.w3.org/2000/09/xmldsig#"><SignatureValue>bW9jaw==</SignatureValue></Signature></evento>` +
    `<retEvento versao="1.00"><infEvento><tpAmb>${tpAmb}</tpAmb><verAplic>SVRS-MOCK</verAplic><cOrgao>31</cOrgao>` +
    `<cStat>${cStat}</cStat><xMotivo>Evento registrado e vinculado a NF-e</xMotivo><chNFe>${chave}</chNFe>` +
    `<tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento><dhRegEvento>2026-11-10T10:00:05-03:00</dhRegEvento>` +
    `<nProt>135260000000999</nProt></infEvento></retEvento></${raiz}>`;
}

const reais = (payload: Record<string, unknown> | null) => {
  const pags = (payload?.pagamentos as Array<{ valor: number }> | undefined) ?? [];
  return Math.round(pags.reduce((s, p) => s + p.valor, 0) * 100) / 100;
};

function respostaStatus(n: NotaMock, status: StatusNota): Record<string, unknown> {
  const base: Record<string, unknown> = {
    invoiceId: n.invoiceId, status, modelo: 55, tpAmb: n.tpAmb, createdAt: n.createdAt, updatedAt: new Date().toISOString(),
  };
  if (status === 'issued' || status === 'cancelled') {
    const dest = (n.payload?.dest as { cnpj?: string; cpf?: string } | undefined) ?? {};
    const total = reais(n.payload);
    Object.assign(base, {
      numero: n.numero, nNf: n.numero, serie: n.serie, chaveAcesso: n.chaveAcesso,
      protocolo: n.protocolo, nProt: n.protocolo, codigoStatus: n.cStat, cStat: n.cStat,
      motivo: n.xMotivo, xMotivo: n.xMotivo, dataRecebimento: n.dhRecbto, dhRecbto: n.dhRecbto,
      valorTotal: total, vNf: total, valorProdutos: total, vProd: total, valorTributos: 0, vTrib: 0,
      naturezaOperacao: n.payload?.naturezaOperacao ?? null, destCpfCnpj: dest.cnpj ?? dest.cpf ?? null,
      destNome: 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL', destUf: 'MG',
    });
  }
  if (status === 'error') Object.assign(base, { codigoStatus: n.cStat, cStat: n.cStat, motivo: n.xMotivo, xMotivo: n.xMotivo, numero: null, errorMessage: n.errorMessage, retryCount: 1 });
  return { ...base, ...n.extra };
}

export async function iniciarNotaasMock(): Promise<NotaasMock> {
  const notas = new Map<string, NotaMock>();
  let ultimo = '';
  const nota = (id: string) => {
    const n = notas.get(id);
    if (!n) throw new Error(`nota ${id} não existe no mock`);
    return n;
  };
  const mock: NotaasMock = {
    baseUrl: '',
    chamadas: [],
    consultas: [],
    cenario: '202',
    cenarioStatus: 'normal',
    cenarioXml: 'normal',
    pedidosXml: [],
    cenarioCancelamento: 'normal',
    pedidosCancelamento: [],
    cenarioXmlEvento: 'normal',
    pedidosXmlEvento: [],
    ambienteProjeto: 2,
    cenarioOrg: 'normal',
    pedidosOrg: [],
    atrasoMs: 0,
    atrasoStatusMs: 0,
    aoReceber: null,
    aoConsultar: null,
    filaStatus: [],
    notas,
    ultimoInvoice: () => ultimo,
    autoriza(id, dhRecbto = '2026-09-28T12:01:02-03:00') {
      const n = nota(id);
      const numero = ++seqNumero;
      Object.assign(n, {
        status: 'issued', numero, chaveAcesso: chaveDe(n.serie, numero), protocolo: `13126${String(numero).padStart(10, '0')}`,
        cStat: 100, xMotivo: 'Autorizado o uso da NF-e', dhRecbto,
      });
      return n;
    },
    rejeita(id) {
      return Object.assign(nota(id), { status: 'error', cStat: 225, xMotivo: 'Rejeição: Falha no Schema XML', errorMessage: 'schema inválido (mock)' });
    },
    muda(id, status) {
      return Object.assign(nota(id), { status });
    },
    criaNotaExterna(dados) {
      const invoiceId = dados.invoiceId ?? `00000000-0000-4000-9000-${String(++seq).padStart(12, '0')}`;
      const n: NotaMock = {
        invoiceId, status: 'queued', tpAmb: 2, payload: null, createdAt: new Date().toISOString(), numero: null, serie: 1,
        chaveAcesso: null, protocolo: null, cStat: null, xMotivo: null, dhRecbto: null, errorMessage: null, ...dados,
      };
      notas.set(invoiceId, n);
      return n;
    },
    entregaWebhook(id, evento, deliveryId) {
      const n = nota(id);
      const data: Record<string, unknown> = { invoiceId: id, chaveAcesso: n.chaveAcesso };
      if (evento === 'nfe.issued') Object.assign(data, { nProt: n.protocolo, cStat: n.cStat, xMotivo: n.xMotivo, dhRecbto: n.dhRecbto });
      if (evento === 'nfe.error') Object.assign(data, { cStat: n.cStat, xMotivo: n.xMotivo });
      if (evento === 'nfe.cancelled') Object.assign(data, { nProt: '135260000000999' });
      return { event: evento, deliveryId: deliveryId ?? `dlv-${++seq}`, timestamp: new Date().toISOString(), data };
    },
    reinicia(cenario = '202') {
      mock.chamadas.length = 0;
      mock.consultas.length = 0;
      mock.cenario = cenario;
      mock.cenarioStatus = 'normal';
      mock.cenarioXml = 'normal';
      mock.pedidosXml.length = 0;
      mock.cenarioCancelamento = 'normal';
      mock.pedidosCancelamento.length = 0;
      mock.cenarioXmlEvento = 'normal';
      mock.pedidosXmlEvento.length = 0;
      mock.ambienteProjeto = 2;
      mock.cenarioOrg = 'normal';
      mock.pedidosOrg.length = 0;
      mock.atrasoMs = 0;
      mock.atrasoStatusMs = 0;
      mock.aoReceber = null;
      mock.aoConsultar = null;
      mock.filaStatus = [];
    },
    encerrar: async () => {},
  };
  const pendentes = new Set<ServerResponse>();

  async function emitir(req: IncomingMessage, res: ServerResponse, corpo: string) {
    const apiKey = (req.headers['x-api-key'] as string | undefined) ?? null;
    const chamada: ChamadaRecebida = {
      metodo: req.method!, caminho: req.url!, temApiKey: !!apiKey, apiKey, corpo,
      contentType: (req.headers['content-type'] as string | undefined) ?? null,
    };
    mock.chamadas.push(chamada);
    mock.aoReceber?.(chamada);
    if (mock.atrasoMs) await new Promise((r) => setTimeout(r, mock.atrasoMs));
    const invoiceId = mock.cenario === '202_invoice_fixo' ? INVOICE_FIXO : `00000000-0000-4000-9000-${String(++seq).padStart(12, '0')}`;
    const createdAt = new Date().toISOString();
    const base = { status: 'queued', modelo: 55, createdAt };
    const registra = (tpAmb: 1 | 2) => {
      let payload: Record<string, unknown> | null = null;
      try { payload = JSON.parse(corpo); } catch { payload = null; }
      notas.set(invoiceId, {
        invoiceId, status: 'queued', tpAmb, payload, createdAt, numero: null, serie: 1,
        chaveAcesso: null, protocolo: null, cStat: null, xMotivo: null, dhRecbto: null, errorMessage: null,
      });
      ultimo = invoiceId;
    };
    switch (mock.cenario) {
      case '202': registra(mock.ambienteProjeto); return responde(res, 202, { invoiceId, tpAmb: mock.ambienteProjeto, ...base });
      case '202_tpamb1': registra(1); return responde(res, 202, { invoiceId, tpAmb: 1, ...base });
      case '202_sem_tpamb': registra(2); return responde(res, 202, { invoiceId, ...base });
      case '202_sem_invoice': return responde(res, 202, { tpAmb: 2, ...base });
      case '202_invoice_fixo': return responde(res, 202, { invoiceId: INVOICE_FIXO, tpAmb: 2, ...base });
      case '400': return responde(res, 400, { error: { code: 'PAYLOAD_INVALID', message: 'Campo obrigatório ausente', campos: ['items[0].ncm'] } });
      case '401': return responde(res, 401, { error: { message: `x-api-key inválida: ${apiKey}` } });
      case '403': return responde(res, 403, { error: { code: 'CREDIT_LIMIT', message: 'Sem créditos' } });
      case '422': return responde(res, 422, { error: { code: 'CERT_MISSING', message: 'Certificado A1 não encontrado' } });
      case '429': return responde(res, 429, { error: { message: 'Rate limit excedido' } }, { 'Retry-After': '37' });
      case '500': registra(2); return responde(res, 500, { error: { message: 'Erro interno' } }); // a nota PODE ter sido criada
      case '503': return responde(res, 503, 'Service Unavailable');
      case 'json_invalido': return responde(res, 202, '{"invoiceId": "abc", tpAmb: ');
      case 'timeout':
        registra(2); // a Notaas recebeu e criou; a resposta é que nunca chega
        pendentes.add(res);
        return;
    }
  }

  async function status(req: IncomingMessage, res: ServerResponse, invoiceId: string) {
    mock.consultas.push(invoiceId);
    mock.aoConsultar?.(invoiceId);
    if (mock.atrasoStatusMs) await new Promise((r) => setTimeout(r, mock.atrasoStatusMs));
    const apiKey = (req.headers['x-api-key'] as string | undefined) ?? '';
    switch (mock.cenarioStatus) {
      case '401': return responde(res, 401, { error: { message: `x-api-key inválida: ${apiKey}` } });
      case '403': return responde(res, 403, { error: { message: 'Projeto sem acesso' } });
      case '404': return responde(res, 404, { error: { message: 'Invoice não encontrada' } });
      case '429': return responde(res, 429, { error: { message: 'Rate limit' } }, { 'Retry-After': '12' });
      case '500': return responde(res, 500, { error: { message: 'Erro interno' } });
      case '503': return responde(res, 503, 'Service Unavailable');
      case 'json_invalido': return responde(res, 200, '{"status": "issued", ');
      case 'timeout': pendentes.add(res); return;
    }
    const n = notas.get(invoiceId);
    if (!n) return responde(res, 404, { error: { message: 'Invoice não encontrada' } });
    const st = mock.filaStatus.length ? mock.filaStatus.shift()! : n.status;
    const corpo = respostaStatus(n, st);
    if (mock.cenarioStatus === 'incompleto') {
      delete corpo.chaveAcesso;
      corpo.status = 'issued';
    }
    if (mock.cenarioStatus === 'outro_invoice') corpo.invoiceId = '00000000-0000-4000-9000-0000000000ff';
    return responde(res, 200, corpo);
  }

  function cancelar(req: IncomingMessage, res: ServerResponse, corpo: string) {
    let c: Record<string, unknown> = {};
    try { c = JSON.parse(corpo); } catch { c = {}; }
    mock.pedidosCancelamento.push({ invoiceId: c.invoiceId, motivo: c.motivo, temApiKey: !!req.headers['x-api-key'], chaves: Object.keys(c).sort() });
    switch (mock.cenarioCancelamento) {
      case '422_prazo': return responde(res, 422, { error: { message: 'Prazo de cancelamento superior ao previsto na Legislação' } });
      case '422_estado': return responde(res, 422, { error: { message: 'Nota não está autorizada' } });
      case '404': return responde(res, 404, { error: { message: 'Invoice não encontrada' } });
      case '401': return responde(res, 401, { error: { message: `x-api-key inválida: ${req.headers['x-api-key']}` } });
      case '429': return responde(res, 429, { error: { message: 'Rate limit excedido' } }, { 'Retry-After': '30' });
      case '500': return responde(res, 500, { error: { message: 'Erro interno' } });
      case 'timeout': pendentes.add(res); return;
    }
    const n = typeof c.invoiceId === 'string' ? notas.get(c.invoiceId) : undefined;
    if (!n) return responde(res, 404, { error: { message: 'Invoice não encontrada' } });
    if (n.status !== 'issued') return responde(res, 422, { error: { message: 'Nota não está autorizada' } });
    return responde(res, 202, { invoiceId: n.invoiceId, status: 'issued' });
  }

  function xml(res: ServerResponse, invoiceId: string) {
    mock.pedidosXml.push(invoiceId);
    const comoXml = (corpo: string) => {
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'Content-Disposition': 'attachment; filename=nfe.xml' });
      res.end(corpo);
    };
    switch (mock.cenarioXml) {
      case '401': return responde(res, 401, { error: { message: 'x-api-key inválida' } });
      case '404': return responde(res, 404, { error: { message: 'Invoice não encontrada' } });
      case '409': return responde(res, 409, { error: { message: 'Status incompatível' } });
      case '429': return responde(res, 429, { error: { message: 'Rate limit' } }, { 'Retry-After': '21' });
      case '500': return responde(res, 500, { error: { message: 'Erro interno' } });
      case 'timeout': pendentes.add(res); return;
      case 'json': return responde(res, 200, { xmlUrl: 'https://exemplo.invalido/xml' });
    }
    const n = notas.get(invoiceId);
    if (!n) return responde(res, 404, { error: { message: 'Invoice não encontrada' } });
    if (n.status !== 'issued' && n.status !== 'cancelled') return responde(res, 409, { error: { message: 'Status incompatível' } });
    switch (mock.cenarioXml) {
      case 'mal_formado': return comoXml(xmlDe(n).replace('</nfeProc>', ''));
      case 'doctype': return comoXml(`<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>${xmlDe(n)}`);
      case 'sem_protocolo': return comoXml(xmlDe(n, { semProtocolo: true }));
      case 'outra_chave': return comoXml(xmlDe(n, { chave: '3'.repeat(44) }));
      case 'tpamb1': return comoXml(xmlDe(n, { tpAmb: 1 }));
      case 'valor_diferente': return comoXml(xmlDe(n, { vNF: '0.01' }));
      default: return comoXml(xmlDe(n));
    }
  }

  function xmlEvento(res: ServerResponse, invoiceId: string) {
    mock.pedidosXmlEvento.push(invoiceId);
    const comoXml = (corpo: string) => {
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(corpo);
    };
    if (mock.cenarioXmlEvento === '404') return responde(res, 404, { error: { message: 'Invoice não encontrada' } });
    const n = notas.get(invoiceId);
    if (!n) return responde(res, 404, { error: { message: 'Invoice não encontrada' } });
    if (mock.cenarioXmlEvento === '409' || n.status !== 'cancelled') return responde(res, 409, { error: { message: 'Status incompatível' } });
    switch (mock.cenarioXmlEvento) {
      case 'outra_chave': return comoXml(xmlEventoDe(n, { chave: '3'.repeat(44) }));
      case 'outro_protocolo': return comoXml(xmlEventoDe(n, { protocoloAutorizacao: '999999999999999' }));
      case 'tpamb_trocado': return comoXml(xmlEventoDe(n, { tpAmb: n.tpAmb === 1 ? 2 : 1 }));
      case 'cstat_rejeitado': return comoXml(xmlEventoDe(n, { cStat: 573 }));
      case 'raiz_errada': return comoXml(xmlEventoDe(n, { raiz: 'envEvento' }));
      default: return comoXml(xmlEventoDe(n));
    }
  }

  function projeto(req: IncomingMessage, res: ServerResponse, projetoId: string) {
    const token = (req.headers['x-api-key'] as string | undefined) ?? null;
    mock.pedidosOrg.push({ projetoId, token });
    switch (mock.cenarioOrg) {
      case '401': return responde(res, 401, { error: { message: `token inválido: ${token}` } });
      case '404': return responde(res, 404, { error: { message: 'Projeto não encontrado' } });
      case '500': return responde(res, 500, { error: { message: 'Erro interno' } });
      case 'timeout': pendentes.add(res); return;
      case 'sem_ambiente': return responde(res, 200, { id: projetoId, name: 'Projeto de teste' });
    }
    if (projetoId !== PROJETO_ID) return responde(res, 404, { error: { message: 'Projeto não encontrado' } });
    return responde(res, 200, { id: projetoId, name: 'Projeto de teste', cnpj: '11444777000161', ambiente: mock.ambienteProjeto });
  }

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let corpo = '';
    req.on('data', (c) => (corpo += c));
    req.on('end', async () => {
      if (req.method === 'POST' && req.url === '/api/v1/nfe/emitir') return emitir(req, res, corpo);
      if (req.method === 'POST' && req.url === '/api/v1/nfe/cancelar') return cancelar(req, res, corpo);
      const m = /^\/api\/v1\/nfe\/invoices\/([^/]+)\/status$/.exec(req.url ?? '');
      if (req.method === 'GET' && m) return status(req, res, decodeURIComponent(m[1]));
      const mx = /^\/api\/v1\/nfe\/invoices\/([^/]+)\/xml$/.exec(req.url ?? '');
      if (req.method === 'GET' && mx) return xml(res, decodeURIComponent(mx[1]));
      const me = /^\/api\/v1\/nfe\/invoices\/([^/]+)\/xml\?type=cancel$/.exec(req.url ?? '');
      if (req.method === 'GET' && me) return xmlEvento(res, decodeURIComponent(me[1]));
      const mp = /^\/api\/v1\/org\/projects\/([^/?]+)$/.exec(req.url ?? '');
      if (req.method === 'GET' && mp) return projeto(req, res, decodeURIComponent(mp[1]));
      return responde(res, 404, { error: 'rota do mock' });
    });
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  mock.baseUrl = `http://127.0.0.1:${port}/api/v1`;
  mock.encerrar = () =>
    new Promise<void>((r) => {
      for (const p of pendentes) p.destroy();
      server.closeAllConnections();
      server.close(() => r());
    });
  return mock;
}
