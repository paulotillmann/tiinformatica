// Edge Function nfe-conciliar — vincula a um documento "sem invoiceId" (envio
// incerto ou execução abandonada) a nota que o operador encontrou no painel
// da Notaas.
//
// Conciliação NÃO é reenvio: aqui nada é emitido. O operador informa SÓ o
// invoiceId; status, chave, protocolo, número e série vêm da Notaas (GET
// status), e o vínculo só é aceito com evidência de que a nota é deste
// documento:
//   - status issued ou cancelled (as respostas em fila/erro não trazem
//     destinatário nem valor para conferir);
//   - modelo 55 e tpAmb do ambiente do documento (2 homologação, 1 produção);
//   - mesmo CPF/CNPJ do destinatário e mesmo valor total do documento;
//   - criada na janela do nosso envio;
//   - invoiceId que não pertence a outro documento.
// Sem evidência, recusa e não grava nada.
//
// Entrada (x-fiscal-secret): { documentoId, invoiceId, motivo, usuarioId }.

import type postgres from 'npm:postgres@3.4.9';
import { exigeChamadaInterna, json } from '../_shared/fiscal.ts';
import { consultarStatusNaNotaas, informeDoStatus, type ConfigNotaas } from '../_shared/notaas.ts';
import { LIMITE_EXECUCAO_EDGE_MS } from '../_shared/nfe-estado.ts';
import { aplicaInforme } from '../_shared/persistencia-nfe.ts';
import { producaoAutorizada, recusaAmbiente } from '../_shared/ambiente-nfe.ts';
import { pedeEmailAutomatico } from '../_shared/email-automatico.ts';
import { confereEvidencia, lePedidoConciliacao, type DocConciliacao } from './regras.ts';

export interface DepsConciliar {
  sql: postgres.Sql | null;
  notaas: ConfigNotaas | null;
  /** Valor CRU de NFE_PRODUCAO_AUTORIZADA, lido a cada pedido. Ausente = só homologação. */
  flagProducao?: () => string | undefined;
  log?: (linha: string) => void;
  /** Etapa 8.4: chamado DEPOIS de gravar quando a nota fica autorizada/cancelada (envio automático do e-mail). */
  aoAutorizarOuCancelar?: (documentoId: string) => void;
}

export function criaHandlerConciliar(deps: DepsConciliar) {
  const log = deps.log ?? ((linha: string) => console.log(linha));
  const recusa = (httpStatus: number, motivo: string, mensagem: string, extra: Record<string, unknown> = {}) =>
    json({ tipo: 'recusada', motivo, mensagem, ...extra }, httpStatus);

  return async function handler(req: Request): Promise<Response> {
    const barrada = exigeChamadaInterna(req);
    if (barrada) return recusa(barrada.status, 'chamada_recusada', 'Chamada interna recusada.');
    const sql = deps.sql;
    if (!sql || !deps.notaas) return recusa(503, 'nao_configurada', 'Função não configurada.');

    let corpo: unknown;
    try {
      corpo = await req.json();
    } catch {
      return recusa(400, 'corpo_invalido', 'Corpo inválido.');
    }
    const p = lePedidoConciliacao(corpo);
    if (!p) return recusa(400, 'corpo_invalido', 'Envie { documentoId, invoiceId, motivo, usuarioId }.');

    const [doc] = await sql<DocConciliacao[]>`
      select id, status, ambiente, invoice_id as "invoiceId", envio_iniciado_em as "envioIniciadoEm",
             envio_processando_em as "envioProcessandoEm", envio_incerto as "envioIncerto",
             destinatario_documento as "destinatarioDocumento", valor_total as "valorTotal"
        from nfe_documentos where id = ${p.documentoId}`;
    if (!doc) return recusa(404, 'nao_encontrado', 'Documento não encontrado.');
    const recusaAmb = recusaAmbiente(doc.ambiente, producaoAutorizada(deps.flagProducao?.()));
    if (recusaAmb) return recusa(422, 'ambiente', recusaAmb);
    if (doc.status !== 'submitting' || doc.invoiceId !== null || doc.envioIniciadoEm === null) {
      return recusa(409, 'estado', 'Só documento enviado e sem invoiceId (incerto ou abandonado) é conciliado.');
    }
    if (!doc.envioIncerto && doc.envioProcessandoEm !== null && Date.now() - doc.envioProcessandoEm.getTime() < LIMITE_EXECUCAO_EDGE_MS) {
      return recusa(409, 'em_processamento', 'O envio ainda pode estar em andamento; aguarde antes de conciliar.');
    }
    const [dono] = await sql`select 1 from nfe_documentos where invoice_id = ${p.invoiceId}`;
    if (dono) return recusa(409, 'invoice_de_outro_documento', 'Este invoiceId já pertence a outro documento.');

    const r = await consultarStatusNaNotaas(deps.notaas, p.invoiceId);
    if (r.tipo === 'nao_encontrada') return recusa(422, 'nao_encontrada', 'A Notaas não encontrou este invoiceId neste projeto.');
    if (r.tipo === 'falha') return json({ tipo: 'falha', motivo: r.motivo, mensagem: r.mensagem, retryAfterSegundos: r.retryAfterSegundos });

    const falhas = confereEvidencia(doc, r);
    if (falhas.length > 0) {
      log(`[nfe-conciliar] documento=${doc.id} evidencia_insuficiente=${falhas.join(',')}`);
      return recusa(422, 'evidencia_insuficiente', 'A nota informada não confere com este documento; nada foi gravado.', { verificacoes: falhas });
    }

    const informe = informeDoStatus(r);
    const ator = { user_id: p.usuarioId, user_name: 'Edge nfe-conciliar', user_agent: 'supabase-edge/nfe-conciliar' };
    const aplicacao = await sql.begin(async (tx) => {
      const a = await aplicaInforme(tx, doc.id, { origem: 'conciliacao', ...informe }, ator, {
        marcaConsulta: true,
        vinculaInvoiceId: p.invoiceId,
        eventoForcado: 'NFE_CONCILIACAO_RESOLVIDA',
        auditoriaExtra: { decisao: 'VINCULAR_INVOICE', motivo: p.motivo, status_notaas: informe.status },
      });
      if (a.tipo === 'aplicado') {
        // Entregas de webhook que chegaram antes do vínculo (órfãs) passam a
        // apontar para o documento; o GET status acima já as supera.
        await tx`update nfe_eventos set nfe_documento_id = ${doc.id}, processado_em = coalesce(processado_em, now())
                  where invoice_id = ${p.invoiceId} and nfe_documento_id is null`;
      }
      return a;
    });
    if (aplicacao.tipo !== 'aplicado') {
      const motivo = aplicacao.tipo === 'conflito' ? aplicacao.motivo : 'nao_encontrado';
      return recusa(409, motivo, 'O documento mudou ou os dados conflitam com outro documento; nada foi gravado.');
    }
    log(`[nfe-conciliar] documento=${doc.id} resultado=conciliada status=${aplicacao.statusDepois}`);
    if (pedeEmailAutomatico(aplicacao.alterado, aplicacao.statusDepois)) deps.aoAutorizarOuCancelar?.(doc.id);
    return json({ tipo: 'conciliada', statusFinal: aplicacao.statusDepois, configuracaoValidada: aplicacao.configuracaoValidada });
  };
}
