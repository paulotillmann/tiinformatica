// Edge Function nfe-danfe — lógica (o index.ts só liga no Deno.serve).
//
// Entrada (x-fiscal-secret): { documentoId } e mais nada.
//
// Reaproveita INTEIRA a nfe-xml (mesmo handler, mesmas regras): segredo, corpo,
// documento autorizado/cancelado (homologação ou produção), XML conferido contra o
// documento — do banco ou, na 1ª vez, da Notaas (e guardado). Só com o XML
// aprovado por ela o PDF é gerado, na hora; nada do PDF é guardado.
//
// Respostas:
//   200 application/pdf   o DANFE (X-Xml-Sha256 = hash do XML usado,
//                          X-Danfe-Folhas = nº de folhas);
//   demais                 o mesmo JSON da nfe-xml (recusa/falha/divergente),
//                          ou { tipo:'falha', motivo:'danfe' } se o PDF não sair.
//
// Não emite, não reenvia, não altera o documento. Logs sem XML, sem dados do
// destinatário e sem segredos.

import type postgres from 'npm:postgres@3.4.9';
import { exigeChamadaInterna, json } from '../_shared/fiscal.ts';
import { geraDanfePdf } from '../_shared/danfe-pdf.ts';
import { criaHandlerXml, type DepsXml } from '../nfe-xml/handler.ts';

export type DepsDanfe = DepsXml;

export function criaHandlerDanfe(deps: DepsDanfe) {
  const log = deps.log ?? ((linha: string) => console.log(linha));
  const handlerXml = criaHandlerXml(deps);

  return async function handler(req: Request): Promise<Response> {
    const inicio = Date.now();
    // O corpo é lido uma vez e repassado igual à nfe-xml (que o valida). O
    // DANFE só sai do XML AUTORIZADO: o pedido do XML de cancelamento
    // ({ documentoId, tipo }), aceito pela nfe-xml, é recusado aqui — depois
    // da conferência do segredo, como lá.
    const corpo = req.method === 'POST' ? await req.text() : null;
    if (corpo !== null && !exigeChamadaInterna(req)) {
      let bruto: unknown = null;
      try { bruto = JSON.parse(corpo); } catch { bruto = null; }
      if (bruto !== null && typeof bruto === 'object' && !Array.isArray(bruto) && 'tipo' in bruto) {
        return json({ tipo: 'falha', motivo: 'recusada', mensagem: 'Corpo inválido: envie somente { documentoId }.' }, 400);
      }
    }
    const respXml = await handlerXml(new Request(req.url, { method: req.method, headers: req.headers, body: corpo }));
    if (respXml.status !== 200) return respXml;
    const r = (await respXml.json()) as { tipo?: string; xml?: string; sha256?: string };
    if (r.tipo !== 'ok' || typeof r.xml !== 'string' || typeof r.sha256 !== 'string') return json(r);

    // Aqui a nfe-xml já aprovou corpo e documento: o id é um UUID válido.
    const documentoId = (JSON.parse(corpo ?? '{}') as { documentoId: string }).documentoId;
    const sql = deps.sql as postgres.Sql;
    const [doc] = await sql<{ status: string }[]>`select status from nfe_documentos where id = ${documentoId}`;
    const cancelada = doc?.status === 'cancelled';

    let pdf: Awaited<ReturnType<typeof geraDanfePdf>>;
    try {
      pdf = await geraDanfePdf(r.xml, { cancelada });
    } catch {
      pdf = { tipo: 'invalido', motivo: 'erro ao gerar o PDF' };
    }
    if (pdf.tipo !== 'ok') {
      log(`[nfe-danfe] ALERTA documento=${documentoId} danfe nao gerado`);
      return json({ tipo: 'falha', motivo: 'danfe', mensagem: 'Não foi possível gerar o DANFE deste XML.' });
    }
    if (pdf.avisos.length) log(`[nfe-danfe] documento=${documentoId} avisos=${pdf.avisos.length}`);
    log(`[nfe-danfe] documento=${documentoId} resultado=ok folhas=${pdf.folhas} bytes=${pdf.pdf.length} ms=${Date.now() - inicio}`);
    return new Response(new Uint8Array(pdf.pdf), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Cache-Control': 'no-store',
        'X-Xml-Sha256': r.sha256,
        'X-Danfe-Folhas': String(pdf.folhas),
      },
    });
  };
}
