// Servidor HTTP que finge ser a Notaas, em 127.0.0.1 (porta aleatória).
//
//   POST /api/v1/nfe/emitir                   conforme `cenario`; cada chamada
//                                             entra em `chamadas` — é a prova de
//                                             "uma única emissão" nos testes;
//   GET  /api/v1/nfe/invoices/{id}/status     conforme `cenarioStatus`; cada
//                                             consulta entra em `consultas`.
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
  autoriza(invoiceId: string): NotaMock;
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
    atrasoMs: 0,
    atrasoStatusMs: 0,
    aoReceber: null,
    aoConsultar: null,
    filaStatus: [],
    notas,
    ultimoInvoice: () => ultimo,
    autoriza(id) {
      const n = nota(id);
      const numero = ++seqNumero;
      Object.assign(n, {
        status: 'issued', numero, chaveAcesso: chaveDe(n.serie, numero), protocolo: `13126${String(numero).padStart(10, '0')}`,
        cStat: 100, xMotivo: 'Autorizado o uso da NF-e', dhRecbto: '2026-09-28T12:01:02-03:00',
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
      case '202': registra(2); return responde(res, 202, { invoiceId, tpAmb: 2, ...base });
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

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let corpo = '';
    req.on('data', (c) => (corpo += c));
    req.on('end', async () => {
      if (req.method === 'POST' && req.url === '/api/v1/nfe/emitir') return emitir(req, res, corpo);
      const m = /^\/api\/v1\/nfe\/invoices\/([^/]+)\/status$/.exec(req.url ?? '');
      if (req.method === 'GET' && m) return status(req, res, decodeURIComponent(m[1]));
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
