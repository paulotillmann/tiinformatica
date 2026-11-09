// XML autorizado da NF-e (GET /nfe/invoices/{invoiceId}/xml na Notaas).
//
// Puro (sem Deno, sem banco, sem rede): o Vitest cobre cada caso.
//   interpretaXml     resposta HTTP → XML em texto ou falha classificada;
//   resumeNfeProc     XML → campos de identificação e autorização (nfeProc);
//   confereXml        resumo × documento gravado → lista de divergências.
//
// O XML só é aceito se for o nfeProc (NF-e + protNFe) DESTE documento:
// mesma chave, protocolo, número, série, modelo 55, ambiente e valor, com
// cStat de autorização. Qualquer divergência recusa — nunca se "ajusta" o XML.

import { leXml, filho, texto, XmlInvalido, type NoXml } from './xml-leitor.ts';
import { limpaTexto, leRetryAfter, type ConfigNotaas } from './notaas.ts';

export type ResultadoXmlNotaas =
  | { tipo: 'ok'; xml: string; httpStatus: number; contentType: string | null; bytes?: Uint8Array }
  | { tipo: 'nao_encontrada'; httpStatus: 404 }
  | {
    tipo: 'falha';
    motivo: 'timeout' | 'erro_servidor' | 'resposta_inesperada' | 'recusada' | 'status_incompativel';
    httpStatus: number | null;
    mensagem: string;
    retryAfterSegundos: number | null;
  };

export const TIMEOUT_XML_MS = 15_000;
/** Um nfeProc com centenas de itens fica bem abaixo disso. */
export const LIMITE_XML_BYTES = 5_000_000;

/** Interpreta a resposta HTTP de GET /xml. Pura: testável sem rede. */
export function interpretaXml(
  httpStatus: number,
  contentType: string | null,
  corpo: string,
  retryAfter: string | null,
  segredos: string[] = [],
): ResultadoXmlNotaas {
  const falha = (motivo: Extract<ResultadoXmlNotaas, { tipo: 'falha' }>['motivo'], mensagem: string, retry: number | null = null) =>
    ({ tipo: 'falha', motivo, httpStatus, mensagem: limpaTexto(mensagem, segredos), retryAfterSegundos: retry }) as const;

  if (httpStatus === 404) return { tipo: 'nao_encontrada', httpStatus: 404 };
  if (httpStatus === 409) return falha('status_incompativel', 'A Notaas informou que a nota não está em situação de fornecer o XML.');
  if (httpStatus === 401 || httpStatus === 403) return falha('recusada', 'Notaas recusou a autenticação/autorização do projeto.');
  if (httpStatus === 429) return falha('recusada', 'Limite de requisições da Notaas.', leRetryAfter(retryAfter));
  if (httpStatus >= 400 && httpStatus < 500) return falha('recusada', `Notaas respondeu HTTP ${httpStatus}.`);
  if (httpStatus < 200 || httpStatus >= 300) return falha('erro_servidor', `Notaas respondeu HTTP ${httpStatus}.`);

  if (corpo.length > LIMITE_XML_BYTES) return falha('resposta_inesperada', 'XML maior que o limite aceito.');
  const tipo = (contentType ?? '').toLowerCase();
  const pareceXml = /^\s*(﻿)?\s*</.test(corpo);
  // A doc diz application/xml; aceitamos text/xml também, mas nunca JSON/HTML.
  if (!pareceXml || tipo.includes('json') || tipo.includes('html')) {
    return falha('resposta_inesperada', 'Resposta da Notaas não é um XML.');
  }
  return { tipo: 'ok', xml: corpo, httpStatus, contentType: contentType ? limpaTexto(contentType, segredos, 100) : null };
}

/**
 * GET {baseUrl}/nfe/invoices/{invoiceId}/xml (XML de emissão = nfeProc) ou,
 * com `tipo` 'cancelamento', ?type=cancel (XML do evento = procEventoNFe).
 * Só leitura na Notaas; nunca repete a chamada.
 */
export async function baixarXmlNaNotaas(
  cfg: ConfigNotaas,
  invoiceId: string,
  tipo: 'autorizado' | 'cancelamento' = 'autorizado',
): Promise<ResultadoXmlNotaas> {
  const f = cfg.fetch ?? fetch;
  const consulta = tipo === 'cancelamento' ? '?type=cancel' : '';
  const url = `${cfg.baseUrl.replace(/\/+$/, '')}/nfe/invoices/${encodeURIComponent(invoiceId)}/xml${consulta}`;
  const controle = new AbortController();
  const timer = setTimeout(() => controle.abort(), cfg.timeoutMs);
  try {
    const resp = await f(url, {
      method: 'GET',
      headers: { Accept: 'application/xml', 'x-api-key': cfg.apiKey },
      signal: controle.signal,
    });
    // Bytes ORIGINAIS: o hash e a cópia guardada são destes bytes, não de um
    // texto re-codificado. UTF-8 inválido é recusado (o nfeProc é UTF-8).
    const bytes = new Uint8Array(await resp.arrayBuffer());
    let corpo: string;
    try {
      corpo = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      return { tipo: 'falha', motivo: 'resposta_inesperada', httpStatus: resp.status, mensagem: 'Resposta da Notaas não é UTF-8 válido.', retryAfterSegundos: null };
    }
    const r = interpretaXml(resp.status, resp.headers.get('content-type'), corpo, resp.headers.get('retry-after'), [cfg.apiKey]);
    return r.tipo === 'ok' ? { ...r, bytes } : r;
  } catch (err) {
    const abortado = controle.signal.aborted || (err as { name?: string })?.name === 'AbortError';
    return abortado
      ? { tipo: 'falha', motivo: 'timeout', httpStatus: null, mensagem: `Sem resposta da Notaas em ${cfg.timeoutMs} ms.`, retryAfterSegundos: null }
      : { tipo: 'falha', motivo: 'resposta_inesperada', httpStatus: null, mensagem: 'Falha de comunicação com a Notaas.', retryAfterSegundos: null };
  } finally {
    clearTimeout(timer);
  }
}

export interface ResumoNfeProc {
  versao: string | null;
  /** Chave pelo atributo Id do infNFe (sem o prefixo "NFe"). */
  chave: string;
  /** Chave informada no protocolo (protNFe/infProt/chNFe). */
  chaveProtocolo: string | null;
  modelo: number | null;
  serie: number | null;
  numero: number | null;
  tpAmb: number | null;
  tpAmbProtocolo: number | null;
  dhEmi: string | null;
  cStat: number | null;
  xMotivo: string | null;
  protocolo: string | null;
  dhRecbto: string | null;
  emitenteCnpj: string | null;
  /** CNPJ ou CPF do destinatário, só dígitos. */
  destinatarioDocumento: string | null;
  valorTotal: string | null;
  quantidadeItens: number;
}

export type LeituraNfeProc = { tipo: 'ok'; resumo: ResumoNfeProc } | { tipo: 'invalido'; motivo: string };

const inteiro = (t: string | null) => (t !== null && /^\d{1,9}$/.test(t) ? Number(t) : null);

export function resumeNfeProc(xml: string): LeituraNfeProc {
  let raiz: NoXml;
  try {
    raiz = leXml(xml, LIMITE_XML_BYTES);
  } catch (e) {
    return { tipo: 'invalido', motivo: e instanceof XmlInvalido ? `XML mal formado (${e.message})` : 'XML ilegível' };
  }
  if (raiz.nome !== 'nfeProc') return { tipo: 'invalido', motivo: `raiz "${raiz.nome}" (esperado nfeProc)` };
  const inf = filho(raiz, 'NFe', 'infNFe');
  if (!inf) return { tipo: 'invalido', motivo: 'nfeProc sem NFe/infNFe' };
  const id = inf.atributos.Id ?? '';
  const m = /^NFe(\d{44})$/.exec(id);
  if (!m) return { tipo: 'invalido', motivo: 'infNFe sem Id de chave válido' };
  const prot = filho(raiz, 'protNFe', 'infProt');
  if (!prot) return { tipo: 'invalido', motivo: 'nfeProc sem protocolo (protNFe/infProt)' };

  const dest = filho(inf, 'dest');
  return {
    tipo: 'ok',
    resumo: {
      versao: raiz.atributos.versao ?? null,
      chave: m[1],
      chaveProtocolo: texto(prot, 'chNFe'),
      modelo: inteiro(texto(inf, 'ide', 'mod')),
      serie: inteiro(texto(inf, 'ide', 'serie')),
      numero: inteiro(texto(inf, 'ide', 'nNF')),
      tpAmb: inteiro(texto(inf, 'ide', 'tpAmb')),
      tpAmbProtocolo: inteiro(texto(prot, 'tpAmb')),
      dhEmi: texto(inf, 'ide', 'dhEmi'),
      cStat: inteiro(texto(prot, 'cStat')),
      xMotivo: texto(prot, 'xMotivo'),
      protocolo: texto(prot, 'nProt'),
      dhRecbto: texto(prot, 'dhRecbto'),
      emitenteCnpj: texto(inf, 'emit', 'CNPJ'),
      destinatarioDocumento: texto(dest, 'CNPJ') ?? texto(dest, 'CPF'),
      valorTotal: texto(inf, 'total', 'ICMSTot', 'vNF'),
      quantidadeItens: inf.filhos.filter((f) => f.nome === 'det').length,
    },
  };
}

/** O que o banco sabe do documento (colunas de nfe_documentos). */
export interface DocumentoParaXml {
  chaveAcesso: string | null;
  protocolo: string | null;
  numero: number | null;
  serie: number | null;
  /** tp_amb gravado (null = ainda não informado). */
  tpAmb: number | null;
  ambiente: string;
  valorTotal: string | null;
  destinatarioDocumento: string | null;
}

const CSTAT_AUTORIZADA = new Set([100, 150]);
const centavos = (v: string | null) => (v === null || v === '' || Number.isNaN(Number(v)) ? null : Math.round(Number(v) * 100));
const digitos = (v: string | null) => (v ? v.replace(/\D/g, '') : '');

/**
 * Lista o que não confere entre o XML e o documento. Vazia = é o XML
 * autorizado deste documento. Campo que o banco não tem (null) é exigido
 * no XML mesmo assim quando é essencial (chave, protocolo, ambiente).
 */
export function confereXml(r: ResumoNfeProc, doc: DocumentoParaXml): string[] {
  const d: string[] = [];
  if (!doc.chaveAcesso || r.chave !== doc.chaveAcesso) d.push('chave');
  if (r.chaveProtocolo !== r.chave) d.push('chave_protocolo');
  if (!doc.protocolo || r.protocolo !== doc.protocolo) d.push('protocolo');
  if (r.modelo !== 55) d.push('modelo');
  if (doc.numero === null || r.numero !== doc.numero) d.push('numero');
  if (doc.serie === null || r.serie !== doc.serie) d.push('serie');
  // Ambiente: o gravado (tp_amb) quando houver; sem ele, o do documento.
  const ambienteEsperado = doc.tpAmb ?? (doc.ambiente === 'homologacao' ? 2 : doc.ambiente === 'producao' ? 1 : null);
  if (ambienteEsperado === null || r.tpAmb !== ambienteEsperado) d.push('ambiente');
  if (r.tpAmbProtocolo !== r.tpAmb) d.push('ambiente_protocolo');
  if (r.cStat === null || !CSTAT_AUTORIZADA.has(r.cStat)) d.push('cstat');
  if (centavos(doc.valorTotal) === null || centavos(r.valorTotal) !== centavos(doc.valorTotal)) d.push('valor_total');
  const destDoc = digitos(doc.destinatarioDocumento);
  if (destDoc && digitos(r.destinatarioDocumento) !== destDoc) d.push('destinatario');
  return d;
}
