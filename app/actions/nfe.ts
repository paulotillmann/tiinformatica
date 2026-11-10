'use server';

// Actions da emissão de NF-e. Camada fina: confere sessão e perfil, monta o
// contexto e delega a regra para lib/fiscal/nfe-servico.ts.
//
// O gateway vem de obterGatewayNfe(): sem NFE_EMISSAO_HABILITADA=true é o
// `gatewayDesativado` — preparar funciona; emitir, reenviar e conciliar por
// invoiceId recusam sem criar nada e nada sai para a Notaas. Emitir e
// reenviar exigem também NFE_EMISSAO_AUTORIZADA=true no Worker e a flag
// NFE_EMISSAO_HABILITADA das Edges, confirmada pela Edge nfe-prontidao. Em
// PRODUÇÃO (configuração fiscal ativa em produção, Etapa 9), tudo isso e
// mais a trava NFE_PRODUCAO_AUTORIZADA no Worker e nas Edges, e a confirmação
// do ambiente por quem emite.

import { headers } from 'next/headers';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { fiscalConfiguracoes } from '@/db/schema/fiscal';
import { auth } from '@/lib/auth/server';
import { userCanAccessRoute } from '@/lib/auth/permissions';
import {
  cancelamentoAutorizado,
  emailAutorizado,
  emissaoAutorizada,
  obterGatewayNfe,
  producaoAutorizadaNoWorker,
  verificarEmissaoPeloGateway,
} from '@/lib/fiscal/nfe-gateway';
import { cancelarNfeServico, type ResultadoCancelamentoNfe } from '@/lib/fiscal/nfe-cancelamento';
import { enviarNfePorEmailServico, type ResultadoEnvioEmailNfe } from '@/lib/fiscal/nfe-email';
import { regrasOperacaoNfe } from '@/lib/fiscal/nfe-regras';
import {
  detalharNfeVenda,
  listarPainelNfe as listarPainelNfeServico,
  listarVendasElegiveisNfe,
  visaoPreparacao,
  type DetalheNfeVenda,
  type PainelNfe,
  type PreparacaoNfeVisao,
  type VendaElegivelNfe,
} from '@/lib/fiscal/nfe-painel';
import {
  conciliarNfeServico,
  consultarStatusNfeServico,
  emitirNfeHomologacaoServico,
  prepararNfeServico,
  reenviarNfeAposErroServico,
  type AtorNfe,
  type ContextoNfe,
  type DecisaoConciliacao,
  type ResultadoConciliacaoNfe,
  type ResultadoEmissaoNfe,
  type ResultadoNfe,
  type ResultadoReenvioNfe,
  type ResultadoStatusNfe,
} from '@/lib/fiscal/nfe-servico';

// Tela /NFE (módulo FISCAL) em telas_sistema. Esconder o botão não é controle
// de acesso: toda action confere aqui, no servidor.
const ROTA_NFE = '/nfe';
// Conciliação muda o destino fiscal de uma tentativa: exige também a tela de
// configuração fiscal (a mesma das actions de app/actions/fiscal.ts).
const ROTA_FISCAL = '/admin/fiscal';

class AcessoNegado extends Error {}

async function exigeAcessoNfe(rotaExtra?: string): Promise<AtorNfe> {
  const reqHeaders = await headers();
  const session = await auth.api.getSession({ headers: reqHeaders });
  if (!session?.user) throw new AcessoNegado('Sessão expirada. Faça login novamente.');
  if (!(await userCanAccessRoute(session.user.id, ROTA_NFE))) {
    throw new AcessoNegado('Seu perfil não tem acesso à emissão de NF-e.');
  }
  if (rotaExtra && !(await userCanAccessRoute(session.user.id, rotaExtra))) {
    throw new AcessoNegado('Seu perfil não tem acesso à conciliação fiscal.');
  }
  return {
    userId: session.user.id,
    userName: session.user.name || session.user.email,
    userEmail: session.user.email,
    ipAddress:
      reqHeaders.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      reqHeaders.get('x-real-ip') ||
      '::1',
    userAgent: reqHeaders.get('user-agent') || 'Browser',
  };
}

function contexto(ator: AtorNfe): ContextoNfe {
  return {
    db, gateway: obterGatewayNfe(), ator, regras: regrasOperacaoNfe(),
    emissaoAutorizada: emissaoAutorizada(), cancelamentoAutorizado: cancelamentoAutorizado(),
    producaoAutorizada: producaoAutorizadaNoWorker(), emailAutorizado: emailAutorizado(),
  };
}

/**
 * O que a tela pode oferecer: as mesmas condições que as actions conferem.
 * A Edge nfe-prontidao só é consultada quando o Worker já autoriza; sem
 * resposta segura, a emissão aparece indisponível.
 */
async function opcoesPainel(ator: AtorNfe) {
  const ctx = contexto(ator);
  const prontidao = ctx.emissaoAutorizada && ctx.gateway.modo !== 'desativado'
    ? await verificarEmissaoPeloGateway(ctx.gateway)
    : null;
  const [cfg] = await db.select({ ambiente: fiscalConfiguracoes.ambiente }).from(fiscalConfiguracoes).where(eq(fiscalConfiguracoes.ativo, true)).limit(1);
  return {
    gatewayModo: ctx.gateway.modo,
    emissaoAutorizada: prontidao?.habilitada === true,
    podeConciliar: await podeConciliar(ator),
    cancelamentoAutorizado: ctx.cancelamentoAutorizado === true,
    producaoAutorizada: ctx.producaoAutorizada === true,
    producaoLiberada: ctx.producaoAutorizada === true && prontidao?.habilitada === true && prontidao.producaoHabilitada,
    ambienteAtivo: cfg?.ambiente ?? null,
    emailAutorizado: ctx.emailAutorizado === true,
  };
}

/** Nunca repassa ao navegador a mensagem crua do banco ou do gateway. */
function falha<T>(acao: string, err: unknown, mensagem: string): ResultadoNfe<T> {
  if (err instanceof AcessoNegado) return { success: false, codigo: 'ACESSO_NEGADO', error: err.message };
  console.error(`[${acao}]`, err instanceof Error ? err.message : err);
  return { success: false, codigo: 'FALHA_INTERNA', error: mensagem };
}

/** A conciliação exige também a tela fiscal; a tela usa isto só para exibir. */
async function podeConciliar(ator: AtorNfe): Promise<boolean> {
  return userCanAccessRoute(ator.userId, ROTA_FISCAL);
}

/**
 * Somente leitura: não grava documento, não chama gateway. Devolve a VISÃO da
 * preparação (resumo, pendências, se a emissão está disponível) — nunca o
 * payload nem o snapshot.
 */
export async function prepararNfe(vendaId: string): Promise<ResultadoNfe<PreparacaoNfeVisao>> {
  try {
    const ator = await exigeAcessoNfe();
    const ctx = contexto(ator);
    const r = await prepararNfeServico(ctx, vendaId);
    if (!r.success) return r;
    return { success: true, data: await visaoPreparacao(db, r.data, await opcoesPainel(ator)) };
  } catch (err) {
    return falha('prepararNfe', err, 'Falha ao preparar a NF-e.');
  }
}

/** Somente leitura: NF-e por venda (última tentativa), indicadores e configuração. */
export async function listarPainelNfe(): Promise<ResultadoNfe<PainelNfe>> {
  try {
    const ator = await exigeAcessoNfe();
    return { success: true, data: await listarPainelNfeServico(db, await opcoesPainel(ator)) };
  } catch (err) {
    return falha('listarPainelNfe', err, 'Falha ao carregar as NF-e.');
  }
}

/** Somente leitura: todas as tentativas de uma venda e seus eventos. */
export async function detalharNfe(vendaId: string): Promise<ResultadoNfe<DetalheNfeVenda>> {
  try {
    const ator = await exigeAcessoNfe();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(vendaId ?? '')) {
      return { success: false, codigo: 'PARAMETRO_INVALIDO', error: 'Venda inválida.' };
    }
    const detalhe = await detalharNfeVenda(db, vendaId, await opcoesPainel(ator));
    if (!detalhe) return { success: false, codigo: 'VENDA_NAO_ENCONTRADA', error: 'Venda não encontrada.' };
    return { success: true, data: detalhe };
  } catch (err) {
    return falha('detalharNfe', err, 'Falha ao carregar o detalhe da NF-e.');
  }
}

/** Somente leitura: vendas que a preparação aceita. */
export async function listarVendasParaNfe(): Promise<ResultadoNfe<VendaElegivelNfe[]>> {
  try {
    await exigeAcessoNfe();
    return { success: true, data: await listarVendasElegiveisNfe(db) };
  } catch (err) {
    return falha('listarVendasParaNfe', err, 'Falha ao carregar as vendas.');
  }
}

/**
 * Emite no ambiente da configuração ativa. `ambienteConfirmado` é o ambiente
 * que a pessoa viu e confirmou na prévia: obrigatório ('producao') para
 * emitir em produção. O nome ficou da fase em que só havia homologação.
 */
export async function emitirNfeHomologacao(vendaId: string, payloadHash: string, ambienteConfirmado?: string): Promise<ResultadoNfe<ResultadoEmissaoNfe>> {
  try {
    const ator = await exigeAcessoNfe();
    return await emitirNfeHomologacaoServico(contexto(ator), vendaId, payloadHash, ambienteConfirmado);
  } catch (err) {
    return falha('emitirNfeHomologacao', err, 'Falha ao emitir a NF-e.');
  }
}

export async function consultarStatusNfe(documentoId: string): Promise<ResultadoNfe<ResultadoStatusNfe>> {
  try {
    const ator = await exigeAcessoNfe();
    return await consultarStatusNfeServico(contexto(ator), documentoId);
  } catch (err) {
    return falha('consultarStatusNfe', err, 'Falha ao consultar o status da NF-e.');
  }
}

/**
 * `payloadHash` é o da preparação que a pessoa conferiu no diálogo de reenvio;
 * o servidor recalcula e só cria a nova tentativa se for igual.
 */
export async function reenviarNfeAposErro(
  documentoId: string,
  motivo: string,
  payloadHash: string,
  ambienteConfirmado?: string,
): Promise<ResultadoNfe<ResultadoReenvioNfe>> {
  try {
    const ator = await exigeAcessoNfe();
    return await reenviarNfeAposErroServico(contexto(ator), documentoId, motivo, payloadHash, ambienteConfirmado);
  } catch (err) {
    return falha('reenviarNfeAposErro', err, 'Falha ao reenviar a NF-e.');
  }
}

/**
 * Conciliação manual de uma tentativa sem invoiceId (envio incerto ou
 * interrompido). Não emite nada: vincula a nota encontrada na Notaas (conferida
 * lá) ou encerra a tentativa como inexistente, para um reenvio explícito.
 */
export async function conciliarNfe(documentoId: string, decisao: DecisaoConciliacao, motivo: string): Promise<ResultadoNfe<ResultadoConciliacaoNfe>> {
  try {
    const ator = await exigeAcessoNfe(ROTA_FISCAL);
    return await conciliarNfeServico(contexto(ator), documentoId, decisao, motivo);
  } catch (err) {
    return falha('conciliarNfe', err, 'Falha ao conciliar a NF-e.');
  }
}

/**
 * Envia ao destinatário, por e-mail, o DANFE e o XML da NF-e (ou, se
 * cancelada, o XML do cancelamento e o DANFE cancelado), com cópia oculta
 * para a empresa (Etapa 8). Exige a trava NFE_EMAIL_AUTORIZADO; o e-mail foi
 * conferido pela pessoa na tela e é validado de novo aqui e na Edge.
 */
export async function enviarNfePorEmail(documentoId: string, destinatario: string): Promise<ResultadoNfe<ResultadoEnvioEmailNfe>> {
  try {
    const ator = await exigeAcessoNfe();
    return await enviarNfePorEmailServico(contexto(ator), documentoId, destinatario);
  } catch (err) {
    return falha('enviarNfePorEmail', err, 'Falha ao enviar a NF-e por e-mail.');
  }
}

/**
 * Pede o cancelamento de uma NF-e autorizada (Etapa 7). Exige a tela fiscal
 * (como a conciliação), a trava NFE_CANCELAMENTO_AUTORIZADO, motivo de 15 a
 * 255 caracteres e a confirmação dupla (`confirmacaoNumero` = número da NF-e,
 * conferido aqui no servidor). O cancelamento só vale quando a SEFAZ
 * confirmar (Consultar status / webhook).
 */
export async function cancelarNfe(documentoId: string, motivo: string, confirmacaoNumero: string): Promise<ResultadoNfe<ResultadoCancelamentoNfe>> {
  try {
    const ator = await exigeAcessoNfe(ROTA_FISCAL);
    return await cancelarNfeServico(contexto(ator), documentoId, motivo, confirmacaoNumero);
  } catch (err) {
    return falha('cancelarNfe', err, 'Falha ao pedir o cancelamento da NF-e.');
  }
}
