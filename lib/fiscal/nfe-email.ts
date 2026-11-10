// Entrega da NF-e ao destinatário por e-mail (Etapa 8) — o que a action
// enviarNfePorEmail executa, e o histórico que a tela mostra.
//
// Antes de pedir qualquer coisa à Edge nfe-email:
//   - trava NFE_EMAIL_AUTORIZADO=true no Worker (ausente = bloqueado);
//   - integração com as Edges ligada;
//   - e-mail do destinatário válido (conferido pela pessoa na tela);
//   - as mesmas regras da Edge (_shared/nfe-email.ts): NF-e autorizada ou
//     cancelada, nada em andamento, sem repetir o mesmo envio há pouco.
// A Edge confere tudo de novo, prepara os anexos dos XMLs guardados, registra
// o envio ANTES do SMTP e grava o resultado uma vez.

import { desc, eq, inArray } from 'drizzle-orm';
import { nfeDocumentos, nfeEnviosEmail } from '@/db/schema/fiscal';
import { clientes } from '@/db/schema/clientes';
import { validaEmail } from '@/supabase/functions/_shared/email-mime';
import { SOLICITANTE_AUTOMATICO, planoEmail, recusaEnvioRepetido } from '@/supabase/functions/_shared/nfe-email';
import { EMAIL_DESABILITADO, enviarEmailPeloGateway } from './nfe-gateway';
import { sanitizaTexto, type BancoNfe, type ContextoNfe, type ResultadoNfe } from './nfe-servico';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ResultadoEnvioEmailNfe {
  resultado: 'ENVIADO';
  destinatario: string;
  copia: string | null;
  anexos: string[];
}

export interface EnvioEmailVisao {
  id: string;
  documentoId: string;
  tipo: 'autorizacao' | 'cancelamento';
  destinatario: string;
  copia: string | null;
  status: 'enviando' | 'enviado' | 'recusado' | 'incerto';
  anexos: string[];
  resposta: string | null;
  /** Etapa 8.4: disparado sozinho quando a nota ficou autorizada/cancelada. */
  automatico: boolean;
  criadoEm: string;
  concluidoEm: string | null;
}

const erro = <T>(codigo: Extract<ResultadoNfe<T>, { success: false }>['codigo'], error: string): ResultadoNfe<T> =>
  ({ success: false, codigo, error });

/** E-mail atual do cadastro do cliente; sem ele, o da preparação da nota. */
export async function emailSugerido(db: BancoNfe, doc: { snapshot: unknown }): Promise<string | null> {
  const dest = (doc.snapshot as { destinatario?: { clienteId?: string; email?: string | null } } | null)?.destinatario;
  if (dest?.clienteId && UUID.test(dest.clienteId)) {
    const [c] = await db.select({ email: clientes.email }).from(clientes).where(eq(clientes.id, dest.clienteId)).limit(1);
    const atual = validaEmail(c?.email);
    if (atual) return atual;
  }
  return validaEmail(dest?.email ?? null);
}

/** Envios de uma lista de documentos, mais recentes primeiro. */
export async function listarEnviosEmail(db: BancoNfe, documentoIds: string[]): Promise<EnvioEmailVisao[]> {
  if (documentoIds.length === 0) return [];
  const linhas = await db.select().from(nfeEnviosEmail).where(inArray(nfeEnviosEmail.documentoId, documentoIds)).orderBy(desc(nfeEnviosEmail.criadoEm));
  return linhas.map((l) => ({
      id: l.id,
      documentoId: l.documentoId,
      tipo: l.tipo as EnvioEmailVisao['tipo'],
      destinatario: l.destinatario,
      copia: l.copia,
      status: l.status as EnvioEmailVisao['status'],
      anexos: ((l.anexos as Array<{ nome?: unknown }>) ?? []).map((a) => String(a.nome ?? '')).filter(Boolean),
      resposta: l.resposta,
      automatico: l.solicitadoPor === SOLICITANTE_AUTOMATICO,
      criadoEm: l.criadoEm.toISOString(),
      concluidoEm: l.concluidoEm?.toISOString() ?? null,
    }));
}

export async function enviarNfePorEmailServico(
  ctx: ContextoNfe,
  documentoId: string,
  destinatario: string,
  agora = Date.now(),
): Promise<ResultadoNfe<ResultadoEnvioEmailNfe>> {
  if (!UUID.test(documentoId ?? '')) return erro('PARAMETRO_INVALIDO', 'Documento inválido.');
  // Trava antes de qualquer leitura.
  if (ctx.emailAutorizado !== true) return erro('EMAIL_NAO_AUTORIZADO', EMAIL_DESABILITADO);
  const email = validaEmail(destinatario);
  if (!email) return erro('EMAIL_INVALIDO', 'Informe um e-mail válido para o destinatário.');

  const [doc] = await ctx.db.select().from(nfeDocumentos).where(eq(nfeDocumentos.id, documentoId));
  if (!doc) return erro('DOCUMENTO_NAO_ENCONTRADO', 'Documento fiscal não encontrado.');
  const plano = planoEmail(doc);
  if ('recusa' in plano) return erro('ESTADO_NAO_PERMITE', plano.recusa);
  const recentes = await ctx.db
    .select({ destinatario: nfeEnviosEmail.destinatario, status: nfeEnviosEmail.status, criadoEm: nfeEnviosEmail.criadoEm })
    .from(nfeEnviosEmail)
    .where(eq(nfeEnviosEmail.documentoId, doc.id))
    .orderBy(desc(nfeEnviosEmail.criadoEm))
    .limit(20);
  const repetido = recusaEnvioRepetido(recentes, email, agora);
  if (repetido) return erro('ESTADO_NAO_PERMITE', repetido);
  if (ctx.gateway.modo === 'desativado') return erro('INTEGRACAO_DESATIVADA', 'A integração fiscal ainda não está habilitada neste ambiente.');

  const r = await enviarEmailPeloGateway(ctx.gateway, { documentoId: doc.id, destinatario: email, usuarioId: ctx.ator.userId });
  if (r.tipo === 'enviado') return { success: true, data: { resultado: 'ENVIADO', destinatario: r.destinatario, copia: r.copia, anexos: r.anexos } };
  if (r.tipo === 'recusado') return erro('EMAIL_RECUSADO', sanitizaTexto(r.mensagem, 300) ?? 'O envio foi recusado.');
  return erro('EMAIL_INCERTO', 'Não foi possível confirmar se o e-mail foi aceito pelo servidor. Confira a caixa do financeiro antes de reenviar.');
}
