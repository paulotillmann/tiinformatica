// Entrega da NF-e ao destinatário por e-mail (Etapa 8) — regras PURAS, as
// mesmas na Edge nfe-email e no Next. Sem Deno, sem banco, sem rede.
//
//   - só NF-e autorizada (envia DANFE + XML autorizado) ou cancelada (envia o
//     XML do cancelamento + o DANFE com a marca de cancelada), com invoiceId e
//     chave;
//   - um envio por vez por documento, e o mesmo pedido não se repete dentro de
//     ESPERA_REENVIO_MS (clique duplo);
//   - destinatário: um e-mail válido, conferido pela pessoa na tela; a cópia
//     oculta para a empresa vai no envelope, nunca no cabeçalho;
//   - homologação: assunto e corpo avisam "SEM VALOR FISCAL".

import { ehAmbienteNfe } from './ambiente-nfe.ts';
import { validaEmail } from './email-mime.ts';

export const ESPERA_REENVIO_MS = 2 * 60_000;

export type TipoEnvioEmail = 'autorizacao' | 'cancelamento';

export interface DocParaEmail {
  status: string;
  ambiente: string;
  invoiceId: string | null;
  chaveAcesso: string | null;
}

/** O que enviar para o documento, ou o motivo de não enviar. */
export function planoEmail(doc: DocParaEmail): { tipo: TipoEnvioEmail } | { recusa: string } {
  if (!ehAmbienteNfe(doc.ambiente)) return { recusa: 'Documento com ambiente desconhecido.' };
  if (!doc.invoiceId || !doc.chaveAcesso) return { recusa: 'NF-e sem identificação completa da Notaas. Use "Consultar status".' };
  if (doc.status === 'issued') return { tipo: 'autorizacao' };
  if (doc.status === 'cancelled') return { tipo: 'cancelamento' };
  return { recusa: 'Só NF-e autorizada ou cancelada é enviada ao cliente.' };
}

export interface EnvioRecente {
  destinatario: string;
  status: string;
  criadoEm: Date | string;
}

/** Envio em andamento, ou o mesmo destinatário há pouco: não repete. null = pode. */
export function recusaEnvioRepetido(recentes: EnvioRecente[], destinatario: string, agora = Date.now()): string | null {
  if (recentes.some((e) => e.status === 'enviando')) return 'Já existe um envio desta NF-e em andamento. Aguarde o resultado.';
  const repetido = recentes.some((e) => e.destinatario === destinatario && e.status === 'enviado' && agora - new Date(e.criadoEm).getTime() < ESPERA_REENVIO_MS);
  return repetido ? 'Esta NF-e acabou de ser enviada para este e-mail. Aguarde alguns minutos antes de reenviar.' : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PedidoEmail { documentoId: string; destinatario: string; usuarioId: string }

/** Corpo aceito pela Edge: exatamente { documentoId, destinatario, usuarioId }. */
export function lePedidoEmail(corpo: unknown): PedidoEmail | null {
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) return null;
  const c = corpo as Record<string, unknown>;
  if (Object.keys(c).sort().join(',') !== 'destinatario,documentoId,usuarioId') return null;
  if (typeof c.documentoId !== 'string' || !UUID.test(c.documentoId)) return null;
  if (typeof c.usuarioId !== 'string' || !c.usuarioId || c.usuarioId.length > 100) return null;
  const destinatario = validaEmail(c.destinatario);
  if (!destinatario) return null;
  return { documentoId: c.documentoId.toLowerCase(), destinatario, usuarioId: c.usuarioId };
}

/** solicitado_por dos envios automáticos (Etapa 8.4). */
export const SOLICITANTE_AUTOMATICO = 'automatico';

/** Envio automático ligado só com o literal "true" (Secret NFE_EMAIL_AUTOMATICO da Edge). */
export function emailAutomaticoHabilitado(valor: string | null | undefined): boolean {
  return valor === 'true';
}

/** Corpo do disparo automático: exatamente { documentoId, automatico: true }. */
export function lePedidoEmailAutomatico(corpo: unknown): { documentoId: string } | null {
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) return null;
  const c = corpo as Record<string, unknown>;
  if (Object.keys(c).sort().join(',') !== 'automatico,documentoId' || c.automatico !== true) return null;
  return typeof c.documentoId === 'string' && UUID.test(c.documentoId) ? { documentoId: c.documentoId.toLowerCase() } : null;
}

/**
 * O automático manda UMA vez por tipo (autorização / cancelamento): se já
 * houve envio aceito, em andamento ou sem confirmação desse tipo, não manda
 * de novo (o manual continua disponível).
 */
export function jaEnviadoAutomatico(envios: Array<{ tipo: string; status: string }>, tipo: TipoEnvioEmail): boolean {
  return envios.some((e) => e.tipo === tipo && (e.status === 'enviado' || e.status === 'enviando' || e.status === 'incerto'));
}

/** Só a 1ª letra e o domínio: "fulano@gmail.com" → "f…@gmail.com". */
export function mascaraEmail(e: string | null | undefined): string | null {
  if (!e) return null;
  const [usuario, dominio] = e.split('@');
  if (!dominio) return '***';
  return `${usuario.slice(0, 1)}…@${dominio}`;
}

export interface DadosConteudo {
  tipo: TipoEnvioEmail;
  ambiente: string;
  emitente: string;
  numero: number | null;
  serie: number | null;
  chaveAcesso: string;
  valorTotal: string | null;
  emitidaEm: Date | string | null;
  canceladaEm: Date | string | null;
  contato: string | null;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const dataBr = (v: Date | string | null) =>
  v ? new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(v)) : '—';
const moeda = (v: string | null) => (v === null ? '—' : new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(v)));
const blocos = (chave: string) => chave.replace(/(\d{4})(?=\d)/g, '$1 ');

/** Assunto, texto e HTML da mensagem. Sem dados além dos da própria nota. */
export function conteudoEmail(d: DadosConteudo): { assunto: string; texto: string; html: string } {
  const homolog = d.ambiente !== 'producao';
  const prefixo = homolog ? '[HOMOLOGAÇÃO - SEM VALOR FISCAL] ' : '';
  const nf = `NF-e nº ${d.numero ?? '—'}${d.serie !== null ? `, série ${d.serie}` : ''}`;
  const cancel = d.tipo === 'cancelamento';
  const assunto = `${prefixo}${cancel ? `Cancelamento da ${nf}` : nf} — ${d.emitente}`;

  const linhas = [
    'Olá,',
    '',
    cancel
      ? `Informamos que a ${nf}, emitida por ${d.emitente}, foi CANCELADA${d.canceladaEm ? ` em ${dataBr(d.canceladaEm)}` : ''}.`
      : `Segue a ${nf} emitida por ${d.emitente}.`,
    '',
    `Chave de acesso: ${blocos(d.chaveAcesso)}`,
    `Emissão: ${dataBr(d.emitidaEm)}`,
    `Valor total: ${moeda(d.valorTotal)}`,
    '',
    cancel ? 'Em anexo: o XML do evento de cancelamento e o DANFE com a marca de cancelada.' : 'Em anexo: o DANFE (PDF) e o XML da nota.',
    'A autenticidade pode ser consultada no portal da NF-e (www.nfe.fazenda.gov.br) pela chave de acesso.',
    ...(homolog ? ['', 'ATENÇÃO: documento emitido em ambiente de HOMOLOGAÇÃO, sem valor fiscal.'] : []),
    '',
    d.contato ? `Dúvidas: responda este e-mail ou escreva para ${d.contato}.` : 'Dúvidas: responda este e-mail.',
    '',
    `${d.emitente}`,
  ];
  const texto = linhas.join('\n');
  const html = `<!doctype html><html lang="pt-BR"><body style="font-family:Arial,Helvetica,sans-serif;color:#222;font-size:14px;line-height:1.5">` +
    linhas.map((l) => (l === '' ? '<br>' : `<div>${esc(l)}</div>`)).join('') + '</body></html>';
  return { assunto, texto, html };
}
