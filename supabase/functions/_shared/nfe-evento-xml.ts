// XML do EVENTO de cancelamento da NF-e (Etapa 9).
//
// A Notaas devolve o XML do evento em GET /nfe/invoices/{id}/xml?type=cancel
// (procEventoNFe: o evento assinado + o retorno da SEFAZ). Em produção ele é
// documento fiscal, com a mesma guarda legal do XML autorizado.
//
// Puro (sem Deno, sem banco, sem rede): o Vitest cobre cada caso.
//   resumeProcEvento  XML → campos de identificação do evento e do registro;
//   confereEvento     resumo × documento gravado → lista de divergências.
//
// O XML só é aceito se for o cancelamento (tpEvento 110111) DESTA nota:
// mesma chave, mesmo protocolo de autorização (detEvento/nProt), ambiente do
// documento, e registrado pela SEFAZ (cStat 135 ou 155). Qualquer
// divergência recusa — nunca se "ajusta" o XML.

import { leXml, filho, texto, XmlInvalido, type NoXml } from './xml-leitor.ts';
import { LIMITE_XML_BYTES } from './nfe-xml.ts';
import { tpAmbEsperado } from './ambiente-nfe.ts';

export const TP_EVENTO_CANCELAMENTO = '110111';
/** 135 = evento registrado e vinculado; 155 = cancelamento homologado fora de prazo. */
const CSTAT_EVENTO_REGISTRADO = new Set([135, 155]);

export interface ResumoProcEvento {
  versao: string | null;
  chave: string | null;
  tpAmb: number | null;
  tpEvento: string | null;
  nSeqEvento: number | null;
  /** Protocolo da AUTORIZAÇÃO da nota, informado no pedido de cancelamento. */
  protocoloAutorizacao: string | null;
  justificativa: string | null;
  // Retorno da SEFAZ (retEvento/infEvento)
  chaveRetorno: string | null;
  tpAmbRetorno: number | null;
  tpEventoRetorno: string | null;
  cStat: number | null;
  xMotivo: string | null;
  /** Protocolo do REGISTRO do evento. */
  protocoloEvento: string | null;
  dhRegEvento: string | null;
}

export type LeituraProcEvento = { tipo: 'ok'; resumo: ResumoProcEvento } | { tipo: 'invalido'; motivo: string };

const inteiro = (t: string | null) => (t !== null && /^\d{1,9}$/.test(t) ? Number(t) : null);

export function resumeProcEvento(xml: string): LeituraProcEvento {
  let raiz: NoXml;
  try {
    raiz = leXml(xml, LIMITE_XML_BYTES);
  } catch (e) {
    return { tipo: 'invalido', motivo: e instanceof XmlInvalido ? `XML mal formado (${e.message})` : 'XML ilegível' };
  }
  if (raiz.nome !== 'procEventoNFe') return { tipo: 'invalido', motivo: `raiz "${raiz.nome}" (esperado procEventoNFe)` };
  const inf = filho(raiz, 'evento', 'infEvento');
  if (!inf) return { tipo: 'invalido', motivo: 'procEventoNFe sem evento/infEvento' };
  const ret = filho(raiz, 'retEvento', 'infEvento');
  if (!ret) return { tipo: 'invalido', motivo: 'procEventoNFe sem retorno da SEFAZ (retEvento/infEvento)' };
  return {
    tipo: 'ok',
    resumo: {
      versao: raiz.atributos.versao ?? null,
      chave: texto(inf, 'chNFe'),
      tpAmb: inteiro(texto(inf, 'tpAmb')),
      tpEvento: texto(inf, 'tpEvento'),
      nSeqEvento: inteiro(texto(inf, 'nSeqEvento')),
      protocoloAutorizacao: texto(inf, 'detEvento', 'nProt'),
      justificativa: texto(inf, 'detEvento', 'xJust'),
      chaveRetorno: texto(ret, 'chNFe'),
      tpAmbRetorno: inteiro(texto(ret, 'tpAmb')),
      tpEventoRetorno: texto(ret, 'tpEvento'),
      cStat: inteiro(texto(ret, 'cStat')),
      xMotivo: texto(ret, 'xMotivo'),
      protocoloEvento: texto(ret, 'nProt'),
      dhRegEvento: texto(ret, 'dhRegEvento'),
    },
  };
}

/** O que o banco sabe do documento (colunas de nfe_documentos). */
export interface DocumentoParaEvento {
  chaveAcesso: string | null;
  /** Protocolo da autorização. */
  protocolo: string | null;
  ambiente: string;
}

/** Lista o que não confere. Vazia = é o XML do cancelamento desta nota. */
export function confereEvento(r: ResumoProcEvento, doc: DocumentoParaEvento): string[] {
  const d: string[] = [];
  if (!doc.chaveAcesso || r.chave !== doc.chaveAcesso) d.push('chave');
  if (r.chaveRetorno !== r.chave) d.push('chave_retorno');
  if (r.tpEvento !== TP_EVENTO_CANCELAMENTO) d.push('tipo_evento');
  if (r.tpEventoRetorno !== null && r.tpEventoRetorno !== r.tpEvento) d.push('tipo_evento_retorno');
  if (!doc.protocolo || r.protocoloAutorizacao !== doc.protocolo) d.push('protocolo_autorizacao');
  const esperado = tpAmbEsperado(doc.ambiente);
  if (esperado === null || r.tpAmb !== esperado) d.push('ambiente');
  if (r.tpAmbRetorno !== r.tpAmb) d.push('ambiente_retorno');
  if (r.cStat === null || !CSTAT_EVENTO_REGISTRADO.has(r.cStat)) d.push('cstat');
  if (!r.protocoloEvento || !/^[0-9]{1,30}$/.test(r.protocoloEvento)) d.push('protocolo_evento');
  return d;
}
