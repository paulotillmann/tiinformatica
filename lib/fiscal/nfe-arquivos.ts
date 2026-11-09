// DANFE, XML autorizado e XML do cancelamento da NF-e (6E.6, Etapa 9): o que
// a rota /api/nfe/... entrega.
//
// Só leitura do documento fiscal. Antes de entregar qualquer arquivo:
//   - documento autorizado ou cancelado (homologação ou produção), com
//     invoiceId e chave; o XML do cancelamento, só de nota cancelada;
//   - a integração com as Edge Functions ligada (mesmo gateway de "Consultar
//     status"); sem ela, nada sai;
//   - XML: o hash dos bytes entregues é o hash que a Edge informou (o mesmo
//     guardado em nfe_xml_autorizados / nfe_xml_eventos) e a chave é a deste
//     documento;
//   - DANFE: é um PDF e veio com o hash do XML usado;
//   - a auditoria é gravada ANTES da entrega: se não gravar, o arquivo não sai.
// Nunca repassa ao navegador mensagem crua da Edge ou da Notaas.

import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { auditLogs } from '@/db/schema/audit-logs';
import { nfeDocumentos, type NfeDocumento } from '@/db/schema/fiscal';
import { ehAmbienteNfe } from '@/supabase/functions/_shared/ambiente-nfe';
import type { GatewayNfe } from './nfe-gateway';
import { auditoria, type AtorNfe, type BancoNfe, type ResultadoNfe } from './nfe-servico';

export type ArquivoNfe = 'danfe' | 'xml' | 'xml-cancelamento';
export type FinalidadeArquivo = 'visualizar' | 'imprimir' | 'baixar';

/** O que a rota pode pedir: XML só se baixa. */
export const FINALIDADES: Record<ArquivoNfe, readonly FinalidadeArquivo[]> = {
  danfe: ['visualizar', 'imprimir', 'baixar'],
  xml: ['baixar'],
  'xml-cancelamento': ['baixar'],
};

export interface ArquivoGerado {
  nome: string;
  tipoMime: string;
  conteudo: Uint8Array;
  /** SHA-256 do XML entregue (autorizado ou do cancelamento), ou do usado no DANFE. */
  xmlSha256: string;
}

export interface ContextoArquivosNfe {
  db: BancoNfe;
  gateway: GatewayNfe;
  ator: AtorNfe;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUS_COM_ARQUIVOS = new Set(['issued', 'cancelled']);

/**
 * Por que DANFE/XML não existem para o documento (null = existem). A tela e a
 * rota usam a mesma regra. Ler arquivos não depende da trava de produção: a
 * nota existe e os XMLs dela têm de ser guardados e entregues.
 */
export function motivoRecusaArquivos(doc: Pick<NfeDocumento, 'ambiente' | 'status' | 'invoiceId' | 'chaveAcesso'>): string | null {
  if (!ehAmbienteNfe(doc.ambiente)) return 'Documento com ambiente desconhecido.';
  if (!STATUS_COM_ARQUIVOS.has(doc.status)) return 'DANFE e XML só existem para NF-e autorizada ou cancelada.';
  if (!doc.invoiceId || !doc.chaveAcesso) return 'NF-e sem identificação completa da Notaas. Use "Consultar status".';
  return null;
}

/** XML do cancelamento: só de nota cancelada (null = existe). */
export function motivoRecusaXmlCancelamento(doc: Pick<NfeDocumento, 'ambiente' | 'status' | 'invoiceId' | 'chaveAcesso'>): string | null {
  const base = motivoRecusaArquivos(doc);
  if (base) return base;
  return doc.status === 'cancelled' ? null : 'O XML do cancelamento só existe para NF-e cancelada.';
}

const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const xmlOk = z.object({
  tipo: z.literal('ok'),
  origem: z.enum(['armazenado', 'notaas']),
  bytes: z.number().int().positive(),
  sha256: hex64,
  xml: z.string().min(1),
  resumo: z.object({ chave: z.string().regex(/^\d{44}$/) }).passthrough(),
});
const danfeOk = z.object({
  tipo: z.literal('pdf'),
  pdf: z.instanceof(Uint8Array),
  xmlSha256: hex64,
  folhas: z.number().int().positive(),
});

const erro = <T>(codigo: Extract<ResultadoNfe<T>, { success: false }>['codigo'], error: string): ResultadoNfe<T> =>
  ({ success: false, codigo, error });

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Falha vinda da Edge → código e mensagem para a tela (nunca o texto cru). */
function falhaExterna<T>(bruto: unknown): ResultadoNfe<T> {
  const r = (bruto && typeof bruto === 'object' ? bruto : {}) as { tipo?: string; motivo?: string };
  if (r.tipo === 'nao_encontrada') return erro('CONFERENCIA_EXTERNA_FALHOU', 'A Notaas não encontrou o XML desta nota.');
  if (r.motivo === 'status_incompativel') return erro('ESTADO_NAO_PERMITE', 'A Notaas ainda não disponibilizou este XML. Tente novamente em instantes.');
  if (r.tipo === 'divergente') return erro('DADOS_EXTERNOS_CONFLITANTES', 'O XML devolvido pela Notaas não confere com esta NF-e. Nada foi gravado.');
  if (r.motivo === 'estado') return erro('ESTADO_NAO_PERMITE', 'DANFE e XML só existem para NF-e autorizada ou cancelada.');
  if (r.motivo === 'integridade') return erro('DADOS_EXTERNOS_CONFLITANTES', 'O XML guardado não confere com o documento. Nada foi entregue; avise o suporte.');
  if (r.motivo === 'danfe') return erro('FALHA_INTERNA', 'Não foi possível gerar o DANFE desta nota.');
  return erro('CONFERENCIA_EXTERNA_FALHOU', 'Não foi possível obter o arquivo agora. Tente novamente em instantes.');
}

export async function obterArquivoNfeServico(
  ctx: ContextoArquivosNfe,
  documentoId: string,
  arquivo: ArquivoNfe,
  finalidade: FinalidadeArquivo,
): Promise<ResultadoNfe<ArquivoGerado>> {
  if (!UUID.test(documentoId ?? '')) return erro('PARAMETRO_INVALIDO', 'Documento inválido.');
  if (!(arquivo in FINALIDADES) || !FINALIDADES[arquivo].includes(finalidade)) return erro('PARAMETRO_INVALIDO', 'Pedido inválido.');

  const [doc] = await ctx.db.select().from(nfeDocumentos).where(eq(nfeDocumentos.id, documentoId));
  if (!doc) return erro('DOCUMENTO_NAO_ENCONTRADO', 'Documento fiscal não encontrado.');
  const recusa = arquivo === 'xml-cancelamento' ? motivoRecusaXmlCancelamento(doc) : motivoRecusaArquivos(doc);
  if (recusa) return erro('ESTADO_NAO_PERMITE', recusa);
  const metodo = arquivo === 'xml' ? ctx.gateway.obterXml : arquivo === 'xml-cancelamento' ? ctx.gateway.obterXmlCancelamento : ctx.gateway.gerarDanfe;
  if (ctx.gateway.modo === 'desativado' || !metodo) {
    return erro('INTEGRACAO_DESATIVADA', 'A integração com a Notaas ainda não está habilitada neste ambiente.');
  }

  let bruto: unknown;
  try {
    bruto = await metodo.call(ctx.gateway, { documentoId: doc.id });
  } catch {
    return erro('CONFERENCIA_EXTERNA_FALHOU', 'Não foi possível obter o arquivo agora. Tente novamente em instantes.');
  }

  let gerado: ArquivoGerado;
  if (arquivo === 'xml' || arquivo === 'xml-cancelamento') {
    const lido = xmlOk.safeParse(bruto);
    if (!lido.success) return falhaExterna(bruto);
    const bytes = new TextEncoder().encode(lido.data.xml);
    // Os bytes entregues têm de ser EXATAMENTE os guardados (mesmo hash).
    if (bytes.length !== lido.data.bytes || (await sha256Hex(bytes)) !== lido.data.sha256 || lido.data.resumo.chave !== doc.chaveAcesso) {
      return erro('DADOS_EXTERNOS_CONFLITANTES', 'O XML recebido não confere com esta NF-e. Nada foi entregue.');
    }
    const nome = arquivo === 'xml' ? `${doc.chaveAcesso}-procNFe.xml` : `${doc.chaveAcesso}-procEventoNFe-cancelamento.xml`;
    gerado = { nome, tipoMime: 'application/xml', conteudo: bytes, xmlSha256: lido.data.sha256 };
  } else {
    const lido = danfeOk.safeParse(bruto);
    if (!lido.success) return falhaExterna(bruto);
    const assinatura = new TextDecoder('latin1').decode(lido.data.pdf.slice(0, 5));
    if (assinatura !== '%PDF-') return erro('CONFERENCIA_EXTERNA_FALHOU', 'Não foi possível gerar o DANFE agora. Tente novamente em instantes.');
    gerado = { nome: `DANFE-${doc.chaveAcesso}.pdf`, tipoMime: 'application/pdf', conteudo: lido.data.pdf, xmlSha256: lido.data.xmlSha256 };
  }

  // Auditoria antes da entrega: sem registro, sem arquivo.
  try {
    await ctx.db.insert(auditLogs).values(
      auditoria(ctx.ator, 'UPDATE', doc.id, null, {
        evento: arquivo === 'xml' ? 'NFE_XML_BAIXADO' : arquivo === 'xml-cancelamento' ? 'NFE_XML_CANCELAMENTO_BAIXADO' : 'NFE_DANFE_GERADO',
        finalidade,
        xml_sha256: gerado.xmlSha256,
        bytes: gerado.conteudo.length,
      }),
    );
  } catch (err) {
    console.error('[obterArquivoNfe] auditoria não gravada', err instanceof Error ? err.message : err);
    return erro('FALHA_INTERNA', 'Não foi possível registrar o acesso ao arquivo. Nada foi entregue; tente novamente.');
  }
  return { success: true, data: gerado };
}
