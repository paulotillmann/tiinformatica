// Edge Function nfe-xml — lógica (o index.ts só liga no Deno.serve).
//
// Entrada (x-fiscal-secret): { documentoId } e mais nada. O invoiceId vem
// SEMPRE do documento gravado, nunca do chamador.
//
// Só documento de homologação já autorizado (issued) ou cancelado, com
// invoiceId. O XML só é aceito se for o nfeProc DESTE documento
// (_shared/nfe-xml.ts: chave, protocolo, número, série, modelo, ambiente,
// cStat e valor).
//
// Guarda (6E.3):
//   A. já existe em nfe_xml_autorizados → devolve dali (sem chamar a Notaas),
//      conferindo de novo hash e conteúdo contra o documento;
//   B. primeira vez → Notaas → validação → INSERT dos bytes originais +
//      auditoria NFE_XML_ARMAZENADO numa transação (ON CONFLICT: chamadas
//      simultâneas gravam uma vez só; a tabela é só inserção).
// O backup do banco (pg_dump) leva os XMLs junto.
//
// Não emite, não reenvia, não altera status nem dado fiscal do documento.
// Logs: documentoId, resultado, HTTP, tamanho e duração; nunca o XML, dados
// do destinatário, a API key ou o x-fiscal-secret.

import type postgres from 'npm:postgres@3.4.9';
import { exigeChamadaInterna, json } from '../_shared/fiscal.ts';
import type { ConfigNotaas } from '../_shared/notaas.ts';
import { baixarXmlNaNotaas, confereXml, resumeNfeProc, type DocumentoParaXml, type ResumoNfeProc } from '../_shared/nfe-xml.ts';
import { leCorpo } from '../nfe-emitir/regras.ts';

export interface DepsXml {
  sql: postgres.Sql | null;
  notaas: ConfigNotaas | null;
  log?: (linha: string) => void;
}

type Doc = DocumentoParaXml & { id: string; status: string; invoiceId: string | null; solicitadoPor: string | null };
type Registro = { sha256: string; bytes: number; xml: Uint8Array };

const STATUS_COM_XML = new Set(['issued', 'cancelled']);
/** SHA-256 dos BYTES (não de um texto re-codificado). */
const sha256Hex = async (b: Uint8Array) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(b)))).map((x) => x.toString(16).padStart(2, '0')).join('');
const ATOR = { user_name: 'Edge nfe-xml', user_agent: 'supabase-edge/nfe-xml' };

/** Só identificação e autorização; nada do destinatário. */
const resumoPublico = (s: ResumoNfeProc) => ({
  versao: s.versao, chave: s.chave, numero: s.numero, serie: s.serie, modelo: s.modelo, tpAmb: s.tpAmb,
  cStat: s.cStat, xMotivo: s.xMotivo, protocolo: s.protocolo, dhRecbto: s.dhRecbto, quantidadeItens: s.quantidadeItens,
});

export function criaHandlerXml(deps: DepsXml) {
  const log = deps.log ?? ((linha: string) => console.log(linha));
  const falha = (httpStatus: number, motivo: string, mensagem: string, extra: Record<string, unknown> = {}) =>
    json({ tipo: 'falha', motivo, mensagem, ...extra }, httpStatus);

  async function audita(sql: postgres.Sql, doc: Doc, dados: Record<string, unknown>) {
    try {
      await sql`
        insert into audit_logs (tabela, registro_id, acao, dados_novos, user_id, user_name, user_agent)
        values ('nfe_documentos', ${doc.id}, 'UPDATE', ${sql.json(dados as postgres.JSONValue)},
                ${doc.solicitadoPor}, ${ATOR.user_name}, ${ATOR.user_agent})`;
    } catch {
      log(`[nfe-xml] ALERTA documento=${doc.id} auditoria nao gravada evento=${String(dados.evento)}`);
    }
  }

  /** XML validado contra o documento, ou a resposta de recusa. */
  function valida(xml: string, doc: Doc): { ok: true; resumo: ResumoNfeProc } | { ok: false; resposta: Record<string, unknown> } {
    const leitura = resumeNfeProc(xml);
    if (leitura.tipo === 'invalido') {
      return { ok: false, resposta: { tipo: 'falha', motivo: 'resposta_inesperada', mensagem: `XML recebido não é um nfeProc válido: ${leitura.motivo}.` } };
    }
    const divergencias = confereXml(leitura.resumo, doc);
    if (divergencias.length > 0) return { ok: false, resposta: { tipo: 'divergente', divergencias, resumo: resumoPublico(leitura.resumo) } };
    return { ok: true, resumo: leitura.resumo };
  }

  return async function handler(req: Request): Promise<Response> {
    const inicio = Date.now();
    const barrada = exigeChamadaInterna(req);
    if (barrada) return falha(barrada.status, 'recusada', 'Chamada interna recusada.');
    const sql = deps.sql;
    if (!sql) return falha(503, 'recusada', 'Banco não configurado na função.');

    let corpo: unknown;
    try {
      corpo = await req.json();
    } catch {
      return falha(400, 'recusada', 'Corpo inválido: envie somente { documentoId }.');
    }
    const documentoId = leCorpo(corpo);
    if (!documentoId) return falha(400, 'recusada', 'Corpo inválido: envie somente { documentoId }.');

    const [doc] = await sql<Doc[]>`
      select id, status, ambiente, invoice_id as "invoiceId", chave_acesso as "chaveAcesso", protocolo,
             numero, serie, tp_amb as "tpAmb", valor_total as "valorTotal",
             destinatario_documento as "destinatarioDocumento", solicitado_por as "solicitadoPor"
        from nfe_documentos where id = ${documentoId}`;
    if (!doc) return falha(404, 'recusada', 'Documento não encontrado.');
    if (doc.ambiente !== 'homologacao') return falha(422, 'recusada', 'Documento fora de homologação.');
    if (!STATUS_COM_XML.has(doc.status) || !doc.invoiceId) {
      return falha(409, 'estado', 'O XML autorizado só existe para NF-e autorizada ou cancelada.');
    }

    const lerRegistro = async () =>
      (await sql<Registro[]>`select sha256, bytes, xml from nfe_xml_autorizados where documento_id = ${doc.id}`)[0];

    /** Responde com o XML registrado, conferindo de novo hash e conteúdo. */
    const deRegistro = async (reg: Registro, origem: 'armazenado' | 'notaas') => {
      const hash = await sha256Hex(reg.xml);
      let texto: string | null = null;
      try { texto = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(reg.xml); } catch { texto = null; }
      const v = texto !== null && hash === reg.sha256 ? valida(texto, doc) : null;
      if (!v || !v.ok) {
        log(`[nfe-xml] ALERTA documento=${doc.id} integridade: XML registrado nao confere`);
        await audita(sql, doc, { evento: 'NFE_XML_INTEGRIDADE_FALHOU', xml_sha256: reg.sha256 });
        return json({ tipo: 'falha', motivo: 'integridade', mensagem: 'O XML registrado não confere com o documento. Nada foi alterado.' });
      }
      log(`[nfe-xml] documento=${doc.id} resultado=ok origem=${origem} bytes=${reg.bytes} ms=${Date.now() - inicio}`);
      return json({ tipo: 'ok', origem, bytes: reg.bytes, sha256: hash, resumo: resumoPublico(v.resumo), xml: texto });
    };

    // ── A. Já registrado ───────────────────────────────────────────────────
    const existente = await lerRegistro();
    if (existente) return deRegistro(existente, 'armazenado');

    // ── B. Primeira obtenção ───────────────────────────────────────────────
    if (!deps.notaas) return falha(503, 'recusada', 'Integração com a Notaas não configurada no servidor.');
    const r = await baixarXmlNaNotaas(deps.notaas, doc.invoiceId);
    if (r.tipo === 'nao_encontrada') {
      log(`[nfe-xml] ALERTA documento=${doc.id} xml nao encontrado na Notaas http=404`);
      return json({ tipo: 'nao_encontrada' });
    }
    if (r.tipo === 'falha') {
      log(`[nfe-xml] documento=${doc.id} resultado=falha motivo=${r.motivo} http=${r.httpStatus ?? '-'} ms=${Date.now() - inicio}`);
      return json({ tipo: 'falha', motivo: r.motivo, mensagem: r.mensagem, retryAfterSegundos: r.retryAfterSegundos });
    }
    const v = valida(r.xml, doc);
    if (!v.ok) {
      log(`[nfe-xml] ALERTA documento=${doc.id} xml recusado tipo=${String(v.resposta.tipo)}`);
      return json(v.resposta);
    }
    const bytes = r.bytes ?? new TextEncoder().encode(r.xml);
    const hash = await sha256Hex(bytes);

    let inserido: boolean;
    try {
      inserido = await sql.begin(async (tx) => {
        const linhas = await tx`
          insert into nfe_xml_autorizados (documento_id, ambiente, xml, sha256, bytes, origem)
          values (${doc.id}, ${doc.ambiente}, ${bytes}, ${hash}, ${bytes.length}, 'notaas')
          on conflict (documento_id) do nothing
          returning documento_id`;
        if (linhas.length === 0) return false;
        await tx`
          insert into audit_logs (tabela, registro_id, acao, dados_novos, user_id, user_name, user_agent)
          values ('nfe_documentos', ${doc.id}, 'UPDATE',
                  ${tx.json({ evento: 'NFE_XML_ARMAZENADO', xml_sha256: hash, xml_bytes: bytes.length, origem: 'notaas' })},
                  ${doc.solicitadoPor}, ${ATOR.user_name}, ${ATOR.user_agent})`;
        return true;
      });
    } catch (err) {
      const codigo = (err as { code?: string })?.code ?? '';
      log(`[nfe-xml] ALERTA documento=${doc.id} gravacao do XML recusada codigo=${codigo || 'desconhecido'}`);
      await audita(sql, doc, { evento: 'NFE_XML_GRAVACAO_RECUSADA', codigo: codigo || null, xml_sha256: hash });
      return json({ tipo: 'falha', motivo: 'registro', mensagem: 'O XML não pôde ser registrado. Nada foi gravado.' });
    }
    if (!inserido) {
      // Outra execução gravou primeiro: o registrado prevalece (é ele que se devolve).
      const reg = await lerRegistro();
      if (reg) return deRegistro(reg, 'armazenado');
      return json({ tipo: 'falha', motivo: 'registro', mensagem: 'O XML não pôde ser registrado. Consulte novamente.' });
    }
    return deRegistro({ sha256: hash, bytes: bytes.length, xml: bytes }, 'notaas');
  };
}
