// Fronteira entre a regra de negócio da NF-e (nfe-servico.ts) e a integração
// externa (Edge Functions → Notaas).
//
// O serviço só conhece este contrato: pede "emita o documento X" ou "qual o
// status da nota Y" e recebe um resultado já normalizado. Quem fala HTTP,
// guarda a API key e sanitiza a resposta da Notaas é a implementação do
// gateway — na E4, a chamada às Edge Functions `nfe-emitir`/`nfe-status`.
//
// Implementações:
//   desativado  recusa tudo sem criar documento (padrão);
//   edge        chama a Edge Function nfe-emitir (nfe-gateway-edge.ts) — só com
//               NFE_EMISSAO_HABILITADA=true e a integração configurada;
//   mock        só nos testes (nfe-gateway-mock.ts). Nunca em runtime: o
//               DATABASE_URL local aponta para o banco de produção, e um mock
//               ligado no `next dev` gravaria NF-e que nunca existiram.

import { z } from 'zod';
import { criarGatewayEdge } from './nfe-gateway-edge';
import { STATUS_NFE, type StatusNfe } from '@/db/schema/fiscal';

// Estados que a Notaas devolve (todos menos o nosso `submitting`).
export const STATUS_EXTERNOS = STATUS_NFE.filter((s) => s !== 'submitting') as Exclude<StatusNfe, 'submitting'>[];
export type StatusExterno = Exclude<StatusNfe, 'submitting'>;

const texto = z.string().max(2000);
const statusExterno = z.enum(STATUS_EXTERNOS as [StatusExterno, ...StatusExterno[]]);
const tpAmb = z.union([z.literal(1), z.literal(2)]).nullable();

/**
 * Resultado de POST /nfe/emitir, já interpretado:
 *   aceita     202 com invoiceId — a Notaas criou a nota;
 *   rejeitada  400/422 — payload recusado, a nota NÃO foi criada;
 *   recusada   401/403/429 — pedido barrado antes de criar a nota;
 *   incerta    timeout, 5xx ou resposta que não dá para ler — NÃO se sabe se
 *              a nota foi criada. Nunca há reenvio automático;
 *   ignorada   a Edge não enviou porque o documento não estava em condição de
 *              envio POR ESTE pedido (já enviado, em envio, não reivindicado).
 *              Nada muda no documento.
 */
export const resultadoEmissaoSchema = z.discriminatedUnion('tipo', [
  z.object({
    tipo: z.literal('aceita'),
    invoiceId: z.string().min(1).max(200),
    status: statusExterno,
    tpAmb,
    criadaEm: texto.nullable().optional(),
  }),
  z.object({
    tipo: z.literal('rejeitada'),
    httpStatus: z.number().int(),
    codigo: texto.nullable(),
    mensagem: texto,
    campos: z.array(texto).max(100).optional(),
  }),
  z.object({
    tipo: z.literal('recusada'),
    httpStatus: z.number().int(),
    mensagem: texto,
    retryAfterSegundos: z.number().int().nonnegative().nullable().optional(),
  }),
  z.object({
    tipo: z.literal('incerta'),
    motivo: z.enum(['timeout', 'erro_servidor', 'resposta_inesperada']),
    httpStatus: z.number().int().nullable().optional(),
    mensagem: texto,
  }),
  z.object({
    tipo: z.literal('ignorada'),
    motivo: z.enum(['nao_encontrado', 'ja_processado', 'nao_reivindicado', 'em_processamento', 'envio_incerto']),
    mensagem: texto,
  }),
]);
export type ResultadoEmissaoGateway = z.infer<typeof resultadoEmissaoSchema>;

/**
 * Resultado da consulta de status (Edge nfe-status → GET
 * /nfe/invoices/{id}/status), normalizado:
 *   ok              a Notaas respondeu; a Edge já aplicou ao documento;
 *   sem_invoice     o documento não tem invoiceId: nada foi consultado, só a
 *                   situação derivada (em processamento, conciliação...);
 *   nao_encontrada  a Notaas não conhece o invoiceId gravado;
 *   falha           não deu para consultar; nada muda no documento.
 */
export const resultadoStatusSchema = z.discriminatedUnion('tipo', [
  z.object({
    tipo: z.literal('ok'),
    status: statusExterno,
    tpAmb,
    numero: z.number().int().nullable().optional(),
    serie: z.number().int().nullable().optional(),
    chaveAcesso: z.string().regex(/^\d{44}$/).nullable().optional(),
    protocolo: texto.nullable().optional(),
    codigoStatus: z.number().int().nullable().optional(),
    motivo: texto.nullable().optional(),
    dataAutorizacao: texto.nullable().optional(),
    valorTotal: z.number().nullable().optional(),
    valorProdutos: z.number().nullable().optional(),
    valorTributos: z.number().nullable().optional(),
    mensagemErro: texto.nullable().optional(),
  }),
  z.object({
    tipo: z.literal('sem_invoice'),
    situacao: z.enum(['AGUARDANDO_ENVIO', 'EM_PROCESSAMENTO_OU_CONCILIACAO', 'CONCILIACAO_NECESSARIA', 'NA_FILA_NOTAAS', 'PROCESSANDO_SEFAZ', 'AUTORIZADA', 'ERRO_CONFIRMADO', 'CANCELADA', 'INUTILIZADA']),
  }),
  z.object({ tipo: z.literal('nao_encontrada') }),
  z.object({
    tipo: z.literal('falha'),
    motivo: z.enum(['timeout', 'erro_servidor', 'resposta_inesperada', 'recusada']),
    mensagem: texto,
    retryAfterSegundos: z.number().int().nonnegative().nullable().optional(),
    /** A Notaas informou dados que conflitam com outro documento (chave de acesso). */
    conflito: z.boolean().optional(),
  }),
]);
export type ResultadoStatusGateway = z.infer<typeof resultadoStatusSchema>;

/**
 * Resultado da conciliação manual (Edge nfe-conciliar): o operador informou um
 * invoiceId e a Edge conferiu na Notaas se a nota é deste documento.
 */
export const resultadoConciliacaoSchema = z.discriminatedUnion('tipo', [
  z.object({ tipo: z.literal('conciliada'), statusFinal: z.enum(STATUS_NFE as unknown as [StatusNfe, ...StatusNfe[]]), configuracaoValidada: z.boolean() }),
  z.object({ tipo: z.literal('recusada'), motivo: z.string().max(60), mensagem: texto, verificacoes: z.array(z.string().max(40)).max(20).optional() }),
  z.object({
    tipo: z.literal('falha'),
    motivo: z.enum(['timeout', 'erro_servidor', 'resposta_inesperada', 'recusada']),
    mensagem: texto,
    retryAfterSegundos: z.number().int().nonnegative().nullable().optional(),
  }),
]);
export type ResultadoConciliacaoGateway = z.infer<typeof resultadoConciliacaoSchema>;

/**
 * Resposta da Edge nfe-prontidao: o que só os Secrets do Supabase sabem —
 * emissão habilitada (NFE_EMISSAO_HABILITADA), produção autorizada
 * (NFE_PRODUCAO_AUTORIZADA) e se a nfe-emitir confere o ambiente do projeto
 * na Notaas (token de organização). Não lê banco nem fala com a Notaas.
 */
export const resultadoProntidaoSchema = z.object({
  tipo: z.literal('prontidao'),
  emissaoHabilitada: z.boolean(),
  producaoHabilitada: z.boolean(),
  conferenciaAmbienteNotaas: z.boolean(),
}).strict();

export type ProntidaoEmissao =
  | { habilitada: true; producaoHabilitada: boolean; conferenciaAmbienteNotaas: boolean }
  | { habilitada: false; motivo: 'desabilitada' | 'indisponivel' };

export interface PedidoConciliacao {
  documentoId: string;
  invoiceId: string;
  motivo: string;
  usuarioId: string;
}

export interface GatewayNfe {
  /** `desativado` recusa criar documentos; `mock` é só teste; `edge` chega na E4. */
  readonly modo: 'desativado' | 'mock' | 'edge';
  emitir(pedido: { documentoId: string }): Promise<unknown>;
  consultarStatus(pedido: { documentoId: string; invoiceId: string }): Promise<unknown>;
  /** Conciliação manual por invoiceId (só o gateway edge implementa). */
  conciliarInvoice?(pedido: PedidoConciliacao): Promise<unknown>;
  /** A emissão está habilitada nas Edge Functions? (Edge nfe-prontidao) */
  verificarEmissao?(): Promise<unknown>;
  /** XML autorizado (Edge nfe-xml). Só leitura; lido por nfe-arquivos.ts. */
  obterXml?(pedido: { documentoId: string }): Promise<unknown>;
  /** PDF do DANFE (Edge nfe-danfe). Só leitura; lido por nfe-arquivos.ts. */
  gerarDanfe?(pedido: { documentoId: string }): Promise<unknown>;
  /** Pedido de cancelamento (Edge nfe-cancelar). Lido por nfe-cancelamento.ts. */
  cancelar?(pedido: PedidoCancelamentoGateway): Promise<unknown>;
  /** XML do evento de cancelamento (Edge nfe-xml, tipo 'cancelamento'). Lido por nfe-arquivos.ts. */
  obterXmlCancelamento?(pedido: { documentoId: string }): Promise<unknown>;
  /** Entrega ao destinatário por e-mail (Edge nfe-email). Lido por nfe-email.ts. */
  enviarEmail?(pedido: PedidoEmailGateway): Promise<unknown>;
}

export interface PedidoEmailGateway {
  documentoId: string;
  destinatario: string;
  usuarioId: string;
}

/**
 * Resultado da entrega por e-mail (Edge nfe-email):
 *   enviado   o servidor de e-mail aceitou a mensagem (com cópia para a empresa);
 *   recusado  nada foi aceito (estado, anexos, servidor recusou...);
 *   incerto   a mensagem foi transmitida e a confirmação não chegou.
 */
export const resultadoEmailSchema = z.discriminatedUnion('tipo', [
  z.object({
    tipo: z.literal('enviado'),
    envioId: z.string().uuid(),
    destinatario: z.string().max(254),
    copia: z.string().max(254).nullable(),
    anexos: z.array(z.string().max(200)).max(10),
  }),
  z.object({ tipo: z.literal('recusado'), motivo: z.string().max(60), mensagem: texto, envioId: z.string().uuid().optional() }),
  z.object({ tipo: z.literal('incerto'), mensagem: texto, envioId: z.string().uuid().optional() }),
]);
export type ResultadoEmailGateway = z.infer<typeof resultadoEmailSchema>;

/** Fora do contrato, erro ou timeout = incerto (a Edge pode ter enviado). Nunca "enviado" presumido. */
export async function enviarEmailPeloGateway(gateway: GatewayNfe, pedido: PedidoEmailGateway): Promise<ResultadoEmailGateway> {
  if (!gateway.enviarEmail) return { tipo: 'recusado', motivo: 'indisponivel', mensagem: 'Envio por e-mail indisponível neste ambiente.' };
  try {
    const lido = resultadoEmailSchema.safeParse(await gateway.enviarEmail(pedido));
    if (lido.success) return lido.data;
    return { tipo: 'incerto', mensagem: 'Resposta da função de e-mail fora do contrato.' };
  } catch {
    return { tipo: 'incerto', mensagem: 'Falha ao chamar a função de e-mail.' };
  }
}

export interface PedidoCancelamentoGateway {
  documentoId: string;
  motivo: string;
  usuarioId: string;
}

/**
 * Resultado do pedido de cancelamento (Edge nfe-cancelar):
 *   aceito    a Notaas aceitou o pedido; a SEFAZ responde depois (consulta de
 *             status ou webhook nfe.cancelled confirmam);
 *   recusado  nada foi pedido à SEFAZ (estado, prazo, Notaas recusou...);
 *   incerto   não se sabe se a Notaas recebeu o pedido.
 */
export const resultadoCancelamentoSchema = z.discriminatedUnion('tipo', [
  z.object({ tipo: z.literal('aceito') }),
  z.object({
    tipo: z.literal('recusado'),
    motivo: z.string().max(60),
    mensagem: texto,
    httpStatus: z.number().int().optional(),
    retryAfterSegundos: z.number().int().nonnegative().nullable().optional(),
  }),
  z.object({ tipo: z.literal('incerto'), mensagem: texto }),
]);
export type ResultadoCancelamentoGateway = z.infer<typeof resultadoCancelamentoSchema>;

/** Fora do contrato, erro ou timeout = incerto (a Edge pode ter pedido). Nunca "aceito" presumido. */
export async function cancelarPeloGateway(gateway: GatewayNfe, pedido: PedidoCancelamentoGateway): Promise<ResultadoCancelamentoGateway> {
  if (!gateway.cancelar) return { tipo: 'recusado', motivo: 'indisponivel', mensagem: 'Cancelamento indisponível neste ambiente.' };
  try {
    const lido = resultadoCancelamentoSchema.safeParse(await gateway.cancelar(pedido));
    if (lido.success) return lido.data;
    return { tipo: 'incerto', mensagem: 'Resposta da função de cancelamento fora do contrato.' };
  } catch {
    return { tipo: 'incerto', mensagem: 'Falha ao chamar a função de cancelamento.' };
  }
}

/**
 * Lê a resposta do gateway sem confiar nela: fora do contrato vira `incerta`
 * (emissão) ou `falha` (status) — nunca um sucesso presumido.
 */
export async function emitirPeloGateway(gateway: GatewayNfe, documentoId: string): Promise<ResultadoEmissaoGateway> {
  try {
    const bruto = await gateway.emitir({ documentoId });
    const lido = resultadoEmissaoSchema.safeParse(bruto);
    if (lido.success) return lido.data;
    return { tipo: 'incerta', motivo: 'resposta_inesperada', httpStatus: null, mensagem: 'Resposta do gateway fora do contrato.' };
  } catch {
    return { tipo: 'incerta', motivo: 'resposta_inesperada', httpStatus: null, mensagem: 'Falha ao chamar o gateway de emissão.' };
  }
}

export async function consultarPeloGateway(
  gateway: GatewayNfe,
  documentoId: string,
  invoiceId: string,
): Promise<ResultadoStatusGateway> {
  try {
    const bruto = await gateway.consultarStatus({ documentoId, invoiceId });
    const lido = resultadoStatusSchema.safeParse(bruto);
    if (lido.success) return lido.data;
    return { tipo: 'falha', motivo: 'resposta_inesperada', mensagem: 'Resposta do gateway fora do contrato.' };
  } catch {
    return { tipo: 'falha', motivo: 'resposta_inesperada', mensagem: 'Falha ao consultar o gateway de status.' };
  }
}

export async function conciliarPeloGateway(gateway: GatewayNfe, pedido: PedidoConciliacao): Promise<ResultadoConciliacaoGateway> {
  if (!gateway.conciliarInvoice) return { tipo: 'falha', motivo: 'recusada', mensagem: 'Conciliação indisponível neste ambiente.' };
  try {
    const lido = resultadoConciliacaoSchema.safeParse(await gateway.conciliarInvoice(pedido));
    if (lido.success) return lido.data;
    return { tipo: 'falha', motivo: 'resposta_inesperada', mensagem: 'Resposta do gateway fora do contrato.' };
  } catch {
    return { tipo: 'falha', motivo: 'resposta_inesperada', mensagem: 'Falha ao chamar o gateway de conciliação.' };
  }
}

/**
 * Pergunta às Edge Functions se a emissão está habilitada. Fail-closed: sem
 * o método, sem resposta, fora do contrato ou erro = não habilitada.
 */
export async function verificarEmissaoPeloGateway(gateway: GatewayNfe): Promise<ProntidaoEmissao> {
  if (!gateway.verificarEmissao) return { habilitada: false, motivo: 'indisponivel' };
  try {
    const lido = resultadoProntidaoSchema.safeParse(await gateway.verificarEmissao());
    if (!lido.success) return { habilitada: false, motivo: 'indisponivel' };
    return lido.data.emissaoHabilitada
      ? { habilitada: true, producaoHabilitada: lido.data.producaoHabilitada, conferenciaAmbienteNotaas: lido.data.conferenciaAmbienteNotaas }
      : { habilitada: false, motivo: 'desabilitada' };
  } catch {
    return { habilitada: false, motivo: 'indisponivel' };
  }
}

export const CANCELAMENTO_DESABILITADO =
  'Cancelamento de NF-e não autorizado neste ambiente (trava NFE_CANCELAMENTO_AUTORIZADO).';

const INDISPONIVEL = 'Integração de emissão com a Notaas ainda não habilitada.';

/** Gateway das actions na E3: nenhum documento é criado, nada sai para a rede. */
export const gatewayDesativado: GatewayNfe = {
  modo: 'desativado',
  async emitir() {
    return { tipo: 'recusada', httpStatus: 503, mensagem: INDISPONIVEL } satisfies ResultadoEmissaoGateway;
  },
  async consultarStatus() {
    return { tipo: 'falha', motivo: 'recusada', mensagem: INDISPONIVEL } satisfies ResultadoStatusGateway;
  },
};

/**
 * Gateway usado pelas actions. Liga a integração com as Edge Functions
 * (consultar status, conciliar) com NFE_EMISSAO_HABILITADA=true, o segredo
 * interno e a URL do projeto; sem eles, tudo segue recusado sem criar
 * documento. EMITIR exige também `emissaoAutorizada()`.
 */
export function obterGatewayNfe(env: Record<string, string | undefined> = process.env): GatewayNfe {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const segredo = env.FISCAL_EDGE_SECRET;
  if (env.NFE_EMISSAO_HABILITADA === 'true' && url && segredo) {
    return criarGatewayEdge({ urlFuncoes: `${url.replace(/\/+$/, '')}/functions/v1`, segredo });
  }
  return gatewayDesativado;
}

export const EMISSAO_DESABILITADA =
  'Emissão de NF-e temporariamente desabilitada. A preparação e a consulta de documentos continuam disponíveis.';

export const EMISSAO_NAO_CONFIRMADA =
  'Não foi possível confirmar a autorização de emissão nas funções fiscais. Nada foi criado nem enviado; tente novamente em instantes.';

/**
 * Autorização operacional de EMITIR (e reenviar) no Worker, separada da
 * integração. Só o literal "true" libera; ausente, outro valor ou falha ao
 * ler = bloqueado. É a primeira das duas autorizações; a segunda é a flag
 * NFE_EMISSAO_HABILITADA das Edge Functions, que o Next não enxerga e por
 * isso pergunta à Edge nfe-prontidao (verificarEmissaoPeloGateway). As duas
 * são conferidas ANTES de qualquer leitura ou gravação fiscal.
 */
export function cancelamentoAutorizado(env: Record<string, string | undefined> = process.env): boolean {
  try {
    return env.NFE_CANCELAMENTO_AUTORIZADO === 'true';
  } catch {
    return false;
  }
}

export function emissaoAutorizada(env: Record<string, string | undefined> = process.env): boolean {
  try {
    return env.NFE_EMISSAO_AUTORIZADA === 'true';
  } catch {
    return false;
  }
}

export const EMAIL_DESABILITADO = 'Envio de NF-e por e-mail não autorizado neste ambiente (trava NFE_EMAIL_AUTORIZADO).';

/** Trava do envio por e-mail no Worker (Etapa 8): só o literal "true" libera. */
export function emailAutorizado(env: Record<string, string | undefined> = process.env): boolean {
  try {
    return env.NFE_EMAIL_AUTORIZADO === 'true';
  } catch {
    return false;
  }
}

/**
 * Trava de PRODUÇÃO no Worker (Etapa 9), separada das de emitir e cancelar:
 * sem NFE_PRODUCAO_AUTORIZADA = "true", nada é emitido, reenviado, conciliado
 * ou cancelado em produção, mesmo com as outras travas abertas. A mesma
 * trava existe nas Edge Functions (perguntada à nfe-prontidao).
 */
export function producaoAutorizadaNoWorker(env: Record<string, string | undefined> = process.env): boolean {
  try {
    return env.NFE_PRODUCAO_AUTORIZADA === 'true';
  } catch {
    return false;
  }
}
