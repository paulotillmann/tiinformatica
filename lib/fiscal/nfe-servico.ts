// Regra de negócio da emissão de NF-e (homologação e, com as travas da Etapa
// 9, produção): prepara, cria o documento com segurança, envia pelo gateway,
// aplica status e controla o reenvio.
//
// Sem 'use server' e sem sessão: quem chama (app/actions/nfe.ts) já conferiu
// login e permissão e passa o contexto pronto. Isso deixa o fluxo inteiro
// testável contra um Postgres descartável com um gateway de mentira.
//
// Garantias (além das do banco, migration 0012):
//   - emissão: a venda é travada (SELECT … FOR UPDATE) enquanto se decide criar
//     o documento; concorrência que escapar esbarra no índice único e devolve
//     o documento que ganhou;
//   - envio: só quem vence o UPDATE atômico de envio_iniciado_em chama o
//     gateway — no máximo UMA chamada de emissão por documento;
//   - o payload enviado é o gravado no documento, cujo hash é o que a pessoa
//     conferiu na tela;
//   - timeout/5xx nunca reenviam sozinhos (envio_incerto);
//   - status só anda para a frente (nfe-status.ts);
//   - emitir NF-e NÃO muda o status da venda, nem estoque, nem financeiro.

import { and, desc, eq, gte, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import type * as schema from '@/db/schema';
import { vendas } from '@/db/schema/vendas';
import { auditLogs } from '@/db/schema/audit-logs';
import { fiscalConfiguracoes, nfeDocumentos, nfeEventos, STATUS_NFE_ATIVOS, type NfeDocumento, type StatusNfe } from '@/db/schema/fiscal';
import { carregarOrigemVenda } from './nfe-origem';
import { prepararNfeVenda, type Ocorrencia, type PreparacaoNfe, type RegrasOperacaoNfe, type SnapshotNfe } from './nfe-payload';
import {
  conciliarPeloGateway,
  consultarPeloGateway,
  EMISSAO_DESABILITADA,
  EMISSAO_NAO_CONFIRMADA,
  emitirPeloGateway,
  verificarEmissaoPeloGateway,
  type GatewayNfe,
  type ResultadoEmissaoGateway,
  type ResultadoStatusGateway,
} from './nfe-gateway';
import { planejaInforme, situacaoDocumento, type SituacaoNfe } from './nfe-status';
import {
  ambienteDiverge,
  ehAmbienteNfe,
  EMISSAO_BLOQUEADA_DIVERGENCIA,
  recusaAmbiente,
  SQL_DOCUMENTO_COM_AMBIENTE_DIVERGENTE,
} from '@/supabase/functions/_shared/ambiente-nfe';

// ── Contexto e resultados ────────────────────────────────────────────────────

export type BancoNfe = PostgresJsDatabase<typeof schema>;
type Tx = Parameters<Parameters<BancoNfe['transaction']>[0]>[0];

export interface AtorNfe {
  userId: string;
  userName: string;
  userEmail: string;
  ipAddress: string;
  userAgent: string;
}

export interface ContextoNfe {
  db: BancoNfe;
  gateway: GatewayNfe;
  ator: AtorNfe;
  regras: RegrasOperacaoNfe;
  /** Emitir/reenviar só com `true` (ver emissaoAutorizada em nfe-gateway.ts). */
  emissaoAutorizada: boolean;
  /** Cancelar só com `true` (ver cancelamentoAutorizado em nfe-gateway.ts). */
  cancelamentoAutorizado?: boolean;
  /**
   * Trava de PRODUÇÃO do Worker (producaoAutorizadaNoWorker). Ausente = só
   * homologação. Emitir/reenviar em produção exige também a trava das Edges
   * (nfe-prontidao); conciliar e cancelar, a das Edges conferida lá.
   */
  producaoAutorizada?: boolean;
  /** Entrega por e-mail só com `true` (ver emailAutorizado em nfe-gateway.ts). */
  emailAutorizado?: boolean;
}

export type CodigoErroNfe =
  | 'PARAMETRO_INVALIDO'
  | 'VENDA_NAO_ENCONTRADA'
  | 'BLOQUEIOS_FISCAIS'
  | 'HASH_DIVERGENTE'
  | 'INTEGRACAO_DESATIVADA'
  | 'EMISSAO_NAO_AUTORIZADA'
  | 'TENTATIVA_ANTERIOR_EXISTE'
  | 'DOCUMENTO_NAO_ENCONTRADO'
  | 'ESTADO_NAO_PERMITE'
  | 'MOTIVO_OBRIGATORIO'
  | 'CONFERENCIA_EXTERNA_FALHOU'
  | 'PROVEDOR_AINDA_PROCESSANDO'
  | 'CONFLITO_TENTATIVA_POSTERIOR'
  | 'DADOS_EXTERNOS_CONFLITANTES'
  | 'CONCILIACAO_NAO_PERMITIDA'
  | 'EVIDENCIA_INSUFICIENTE'
  | 'EVENTOS_ORFAOS_PENDENTES'
  | 'ACESSO_NEGADO'
  | 'CANCELAMENTO_NAO_AUTORIZADO'
  | 'CONFIRMACAO_INVALIDA'
  | 'CANCELAMENTO_RECUSADO'
  | 'CANCELAMENTO_INCERTO'
  | 'PRODUCAO_NAO_AUTORIZADA'
  | 'AMBIENTE_NAO_CONFIRMADO'
  | 'AMBIENTE_DIVERGENTE'
  | 'EMAIL_NAO_AUTORIZADO'
  | 'EMAIL_INVALIDO'
  | 'EMAIL_RECUSADO'
  | 'EMAIL_INCERTO'
  | 'FALHA_INTERNA';

export type ResultadoNfe<T> =
  | { success: true; data: T }
  | { success: false; codigo: CodigoErroNfe; error: string; bloqueios?: Ocorrencia[] };

const erro = <T>(codigo: CodigoErroNfe, error: string, bloqueios?: Ocorrencia[]): ResultadoNfe<T> =>
  ({ success: false, codigo, error, ...(bloqueios ? { bloqueios } : {}) });

/** O que a tela pode ver de um documento. Sem snapshot nem payload. */
export interface ResumoDocumentoNfe {
  id: string;
  origemId: string;
  tentativa: number;
  documentoAnteriorId: string | null;
  chaveIdempotencia: string;
  status: StatusNfe;
  ambiente: string;
  invoiceId: string | null;
  envioIniciado: boolean;
  /** Uma execução da Edge adquiriu o envio e ainda não registrou resultado. */
  envioProcessando: boolean;
  envioIncerto: boolean;
  /** Situação derivada (sem coluna própria): o que a tela deve mostrar. */
  situacao: SituacaoNfe;
  numero: number | null;
  serie: number | null;
  chaveAcesso: string | null;
  protocolo: string | null;
  codigoStatus: number | null;
  motivo: string | null;
  payloadHash: string | null;
  valorTotal: string | null;
  emitidaEm: string | null;
  criadoEm: string;
  atualizadoEm: string;
  statusConsultadoEm: string | null;
}

export function resumo(d: NfeDocumento): ResumoDocumentoNfe {
  return {
    id: d.id,
    origemId: d.origemId,
    tentativa: d.tentativa,
    documentoAnteriorId: d.documentoAnteriorId,
    chaveIdempotencia: d.chaveIdempotencia,
    status: d.status as StatusNfe,
    ambiente: d.ambiente,
    invoiceId: d.invoiceId,
    envioIniciado: d.envioIniciadoEm !== null,
    envioProcessando: d.envioProcessandoEm !== null,
    envioIncerto: d.envioIncerto,
    situacao: situacaoDocumento(d),
    numero: d.numero,
    serie: d.serie,
    chaveAcesso: d.chaveAcesso,
    protocolo: d.protocolo,
    codigoStatus: d.codigoStatus,
    motivo: d.motivo,
    payloadHash: d.payloadHash,
    valorTotal: d.valorTotal,
    emitidaEm: d.emitidaEm?.toISOString() ?? null,
    criadoEm: d.createdAt.toISOString(),
    atualizadoEm: d.updatedAt.toISOString(),
    statusConsultadoEm: d.statusConsultadoEm?.toISOString() ?? null,
  };
}

// ── Utilitários ──────────────────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/;
const ATIVOS = STATUS_NFE_ATIVOS as readonly string[];

/** Texto vindo de fora (gateway, motivo digitado) antes de ir para banco/log. */
export function sanitizaTexto(valor: string | null | undefined, max = 500): string | null {
  if (valor === null || valor === undefined) return null;
  return valor
    .replace(/ntaas_[A-Za-z0-9_-]+/g, 'ntaas_[redacted]')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .trim()
    .slice(0, max);
}

/** Erro do postgres-js, embrulhado ou não pelo Drizzle (DrizzleQueryError.cause). */
function erroPg(err: unknown): { code?: unknown; constraint_name?: unknown } | null {
  const e = err as { code?: unknown; constraint_name?: unknown; cause?: { code?: unknown; constraint_name?: unknown } } | null;
  if (typeof e?.code === 'string') return e;
  if (typeof e?.cause?.code === 'string') return e.cause;
  return null;
}

/**
 * Violação de unicidade de UMA das constraints de idempotência (e não, por
 * exemplo, a chave de acesso única — duplicata ali é problema sério e sobe).
 */
function violou(err: unknown, ...constraints: string[]): boolean {
  const e = erroPg(err);
  return e?.code === '23505' && typeof e.constraint_name === 'string' && constraints.includes(e.constraint_name);
}
const IDX_ORIGEM_ATIVA = 'nfe_documentos_origem_ativa_idx';
const UQ_CHAVE_IDEMPOTENCIA = 'nfe_documentos_chave_idempotencia_unique';
const UQ_DOCUMENTO_ANTERIOR = 'nfe_documentos_documento_anterior_id_unique';

export function auditoria(ator: AtorNfe, acao: 'INSERT' | 'UPDATE', registroId: string, dadosAntigos: unknown, dadosNovos: Record<string, unknown>) {
  // audit_logs_acao_check (produção) aceita só INSERT/UPDATE/DELETE/LOGIN/LOGOFF;
  // o evento específico vai em dados_novos.evento. Nunca payload nem snapshot.
  return {
    tabela: 'nfe_documentos',
    registroId,
    acao,
    dadosAntigos: dadosAntigos ?? null,
    dadosNovos,
    userId: ator.userId,
    userName: ator.userName,
    userEmail: ator.userEmail,
    ipAddress: ator.ipAddress,
    userAgent: ator.userAgent,
  };
}

async function documentosDaVenda(exec: BancoNfe | Tx, vendaId: string) {
  return exec
    .select()
    .from(nfeDocumentos)
    .where(and(eq(nfeDocumentos.origemTipo, 'venda'), eq(nfeDocumentos.origemId, vendaId)))
    .orderBy(desc(nfeDocumentos.tentativa));
}

async function documentoAtivoDaVenda(exec: BancoNfe | Tx, vendaId: string) {
  const [doc] = await exec
    .select()
    .from(nfeDocumentos)
    .where(and(
      eq(nfeDocumentos.origemTipo, 'venda'),
      eq(nfeDocumentos.origemId, vendaId),
      inArray(nfeDocumentos.status, [...ATIVOS]),
    ))
    .limit(1);
  return doc ?? null;
}

async function documentoPorId(exec: BancoNfe | Tx, id: string, travar = false) {
  const q = exec.select().from(nfeDocumentos).where(eq(nfeDocumentos.id, id)).limit(1);
  const [doc] = travar ? await q.for('update') : await q;
  return doc ?? null;
}

function colunasDoSnapshot(prep: PreparacaoNfe) {
  const s: SnapshotNfe = prep.snapshot;
  return {
    ambiente: s.emitente!.ambiente,
    snapshot: s,
    payloadEnvio: prep.payload!,
    payloadHash: prep.payloadHash!,
    destinatarioDocumento: s.destinatario?.documento ?? null,
    destinatarioNome: s.destinatario?.nome ?? null,
    destinatarioUf: s.destinatario?.endereco.uf ?? null,
    valorProdutos: s.totais.produtos,
    valorTotal: s.totais.total,
  };
}

/**
 * As DUAS autorizações de emitir, antes de qualquer leitura ou escrita fiscal:
 *   1. Worker: NFE_EMISSAO_AUTORIZADA (ctx.emissaoAutorizada);
 *   2. Supabase: NFE_EMISSAO_HABILITADA, perguntada à Edge nfe-prontidao (o
 *      Next não enxerga os Secrets das Edges).
 * Sem resposta segura da Edge = bloqueado. Também bloqueia enquanto houver
 * documento com tpAmb divergente do seu ambiente (a Notaas pode estar no
 * ambiente errado). Devolve se PRODUÇÃO está liberada dos dois lados
 * (NFE_PRODUCAO_AUTORIZADA no Worker e nas Edges) — quem decide se a nota é
 * de produção é a preparação, dentro da transação.
 */
async function autorizacaoEmissao<T>(ctx: ContextoNfe): Promise<{ erro: ResultadoNfe<T> } | { producaoLiberada: boolean }> {
  if (ctx.emissaoAutorizada !== true) return { erro: erro('EMISSAO_NAO_AUTORIZADA', EMISSAO_DESABILITADA) };
  const prontidao = await verificarEmissaoPeloGateway(ctx.gateway);
  if (!prontidao.habilitada) {
    return { erro: erro('EMISSAO_NAO_AUTORIZADA', prontidao.motivo === 'desabilitada' ? EMISSAO_DESABILITADA : EMISSAO_NAO_CONFIRMADA) };
  }
  const [divergente] = await ctx.db
    .select({ id: nfeDocumentos.id })
    .from(nfeDocumentos)
    .where(sql.raw(SQL_DOCUMENTO_COM_AMBIENTE_DIVERGENTE))
    .limit(1);
  if (divergente) return { erro: erro('AMBIENTE_DIVERGENTE', EMISSAO_BLOQUEADA_DIVERGENCIA) };
  return { producaoLiberada: ctx.producaoAutorizada === true && prontidao.producaoHabilitada };
}

/**
 * Ambiente da nota que vai nascer (o da configuração ativa, vindo da
 * preparação): produção exige a trava dos dois lados E a confirmação
 * explícita de quem emite (`ambienteConfirmado` = 'producao', o ambiente que
 * a pessoa viu na prévia). Homologação aceita confirmação ausente
 * (compatível), mas nunca uma diferente.
 */
function recusaAmbienteDaEmissao<T>(ambiente: string, producaoLiberada: boolean, ambienteConfirmado: string | undefined): ResultadoNfe<T> | null {
  const recusa = recusaAmbiente(ambiente, producaoLiberada);
  if (recusa) return erro('PRODUCAO_NAO_AUTORIZADA', recusa);
  if (ambiente === 'producao' && ambienteConfirmado !== 'producao') {
    return erro('AMBIENTE_NAO_CONFIRMADO', 'Esta NF-e será emitida em PRODUÇÃO, com valor fiscal. Confirme o ambiente na prévia antes de emitir.');
  }
  if (ambienteConfirmado !== undefined && ambienteConfirmado !== ambiente) {
    return erro('AMBIENTE_NAO_CONFIRMADO', 'O ambiente fiscal mudou desde a preparação. Prepare a NF-e novamente antes de emitir.');
  }
  return null;
}

// ── Preparação (somente leitura) ─────────────────────────────────────────────

export interface ResultadoPreparacaoNfe extends PreparacaoNfe {
  venda: {
    id: string;
    numero: number | null;
    status: string;
    clienteNome: string | null;
    valorTotal: string | null;
    quantidadeItens: number;
  };
  documentos: ResumoDocumentoNfe[];
}

export async function prepararNfeServico(ctx: ContextoNfe, vendaId: string): Promise<ResultadoNfe<ResultadoPreparacaoNfe>> {
  if (!UUID.test(vendaId ?? '')) return erro('PARAMETRO_INVALIDO', 'Venda inválida.');
  const origem = await carregarOrigemVenda(ctx.db, vendaId);
  if (!origem) return erro('VENDA_NAO_ENCONTRADA', 'Venda não encontrada.');
  const prep = prepararNfeVenda(origem, ctx.regras);
  const docs = await documentosDaVenda(ctx.db, vendaId);
  return {
    success: true,
    data: {
      ...prep,
      venda: {
        id: origem.venda.id,
        numero: origem.venda.numero,
        status: origem.venda.status,
        clienteNome: origem.cliente?.nomeRazaoSocial ?? null,
        valorTotal: prep.snapshot.totais.total,
        quantidadeItens: origem.itens.length,
      },
      documentos: docs.map(resumo),
    },
  };
}

// ── Emissão ──────────────────────────────────────────────────────────────────

export interface ResultadoEmissaoNfe {
  /**
   * ENVIADO     este pedido criou (ou retomou) o documento e chamou o gateway;
   * JA_EXISTIA  já havia NF-e ativa para a venda — nada foi criado nem enviado.
   */
  resultado: 'ENVIADO' | 'JA_EXISTIA';
  documento: ResumoDocumentoNfe;
  avisos: Ocorrencia[];
}

/**
 * Emite a NF-e da venda no ambiente da configuração fiscal ativa
 * (homologação, ou produção com as travas e a confirmação — Etapa 9). O nome
 * ficou da fase em que só havia homologação.
 *
 * `ambienteConfirmado`: o ambiente que a pessoa viu na prévia. Obrigatório
 * ('producao') para emitir em produção; em homologação pode faltar.
 */
export async function emitirNfeHomologacaoServico(
  ctx: ContextoNfe,
  vendaId: string,
  payloadHash: string,
  ambienteConfirmado?: string,
): Promise<ResultadoNfe<ResultadoEmissaoNfe>> {
  if (!UUID.test(vendaId ?? '')) return erro('PARAMETRO_INVALIDO', 'Venda inválida.');
  if (!HASH.test(payloadHash ?? '')) return erro('PARAMETRO_INVALIDO', 'Identificador da preparação inválido. Prepare a NF-e novamente.');
  if (ctx.gateway.modo === 'desativado') {
    return erro('INTEGRACAO_DESATIVADA', 'A emissão com a Notaas ainda não está habilitada neste ambiente.');
  }
  // Antes de travar a venda ou criar documento: sem autorização, nada é gravado.
  const autorizacao = await autorizacaoEmissao<ResultadoEmissaoNfe>(ctx);
  if ('erro' in autorizacao) return autorizacao.erro;

  type Decisao =
    | { tipo: 'criado'; doc: NfeDocumento }
    | { tipo: 'existente'; doc: NfeDocumento }
    | { tipo: 'erro'; r: ResultadoNfe<ResultadoEmissaoNfe> };

  let decisao: Decisao;
  try {
    decisao = await ctx.db.transaction(async (tx): Promise<Decisao> => {
      // 1. Trava a venda: pedidos concorrentes para ela esperam aqui.
      const [travada] = await tx.select({ id: vendas.id }).from(vendas).where(eq(vendas.id, vendaId)).for('update');
      if (!travada) return { tipo: 'erro', r: erro('VENDA_NAO_ENCONTRADA', 'Venda não encontrada.') };

      // 2. Já existe NF-e ativa? Então este é um duplo clique/retry: não cria outra.
      const ativo = await documentoAtivoDaVenda(tx, vendaId);
      if (ativo) return { tipo: 'existente', doc: ativo };

      // 3. Já houve tentativa (em error, cancelled...)? Emissão nova não; só reenvio explícito.
      const [ultima] = await documentosDaVenda(tx, vendaId);
      if (ultima) {
        return {
          tipo: 'erro',
          r: erro(
            'TENTATIVA_ANTERIOR_EXISTE',
            ultima.status === 'error'
              ? 'A última tentativa desta venda terminou em erro. Use "Reenviar após erro", informando o motivo.'
              : `Esta venda já tem NF-e em ${ultima.status}; não é possível emitir outra.`,
          ),
        };
      }

      // 4. Prepara de novo, dentro da transação, com a venda travada.
      const origem = await carregarOrigemVenda(tx, vendaId);
      if (!origem) return { tipo: 'erro', r: erro('VENDA_NAO_ENCONTRADA', 'Venda não encontrada.') };
      const prep = prepararNfeVenda(origem, ctx.regras);
      if (prep.bloqueios.length > 0 || !prep.payload || !prep.payloadHash) {
        return { tipo: 'erro', r: erro('BLOQUEIOS_FISCAIS', 'A NF-e tem pendências que impedem a emissão.', prep.bloqueios) };
      }
      if (prep.payloadHash !== payloadHash) {
        return {
          tipo: 'erro',
          r: erro('HASH_DIVERGENTE', 'Os dados da venda mudaram depois da preparação. Prepare a NF-e novamente antes de emitir.'),
        };
      }
      // Ambiente da nota = o da configuração ativa (o banco confere de novo no INSERT).
      const recusaAmb = recusaAmbienteDaEmissao<ResultadoEmissaoNfe>(prep.snapshot.emitente!.ambiente, autorizacao.producaoLiberada, ambienteConfirmado);
      if (recusaAmb) return { tipo: 'erro', r: recusaAmb };

      // 5. Cria a tentativa 1. A chave de idempotência é gerada pelo banco.
      const [doc] = await tx
        .insert(nfeDocumentos)
        .values({
          origemTipo: 'venda',
          origemId: vendaId,
          tentativa: 1,
          status: 'submitting',
          solicitadoPor: ctx.ator.userId,
          ...colunasDoSnapshot(prep),
        })
        .returning();
      await tx.insert(auditLogs).values(
        auditoria(ctx.ator, 'INSERT', doc.id, null, {
          evento: 'NFE_EMISSAO_INICIADA',
          venda_id: vendaId,
          venda_numero: origem.venda.numero,
          tentativa: 1,
          chave_idempotencia: doc.chaveIdempotencia,
          payload_hash: doc.payloadHash,
          ambiente: doc.ambiente,
        }),
      );
      return { tipo: 'criado', doc };
    });
  } catch (err) {
    // Corrida que passou pela trava (ex.: outra instância sem ela): o índice
    // único barrou; devolve o documento que ganhou.
    if (violou(err, IDX_ORIGEM_ATIVA, UQ_CHAVE_IDEMPOTENCIA)) {
      const ativo = await documentoAtivoDaVenda(ctx.db, vendaId);
      if (ativo) return { success: true, data: { resultado: 'JA_EXISTIA', documento: resumo(ativo), avisos: [] } };
    }
    throw err;
  }

  if (decisao.tipo === 'erro') return decisao.r;

  if (decisao.tipo === 'existente') {
    const doc = decisao.doc;
    // Documento criado mas nunca enviado (o pedido anterior caiu entre o
    // commit e o envio): retoma, desde que seja exatamente o que foi conferido.
    const retomavel = doc.status === 'submitting' && doc.envioIniciadoEm === null && doc.payloadHash === payloadHash;
    if (!retomavel) return { success: true, data: { resultado: 'JA_EXISTIA', documento: resumo(doc), avisos: [] } };
  }

  return enviarDocumento(ctx, decisao.doc.id);
}

/**
 * Reivindica o envio (UPDATE atômico) e, se vencer, chama o gateway e aplica
 * o resultado. Quem perde a reivindicação não chama nada.
 */
async function enviarDocumento(ctx: ContextoNfe, documentoId: string): Promise<ResultadoNfe<ResultadoEmissaoNfe>> {
  const [reivindicado] = await ctx.db
    .update(nfeDocumentos)
    .set({ envioIniciadoEm: sql`now()`, updatedAt: sql`now()` })
    .where(and(
      eq(nfeDocumentos.id, documentoId),
      eq(nfeDocumentos.status, 'submitting'),
      isNull(nfeDocumentos.envioIniciadoEm),
      isNull(nfeDocumentos.invoiceId),
    ))
    .returning({ id: nfeDocumentos.id });

  if (!reivindicado) {
    const atual = await documentoPorId(ctx.db, documentoId);
    return { success: true, data: { resultado: 'JA_EXISTIA', documento: resumo(atual!), avisos: [] } };
  }

  const resultado = await emitirPeloGateway(ctx.gateway, documentoId);
  const avisos: Ocorrencia[] = [];
  const doc = await ctx.db.transaction(async (tx) => aplicarResultadoEmissao(tx, ctx.ator, documentoId, resultado, avisos, ctx.gateway.modo));
  return { success: true, data: { resultado: 'ENVIADO', documento: resumo(doc), avisos } };
}

const AVISO_ENVIO_INCERTO: Ocorrencia = {
  codigo: 'ENVIO_INCERTO',
  mensagem: 'Não foi possível confirmar se a Notaas recebeu a NF-e. Nada será reenviado automaticamente; confira no painel da Notaas e concilie.',
};

/** Aviso para um documento que ficou sem confirmação (preservado como está). */
function avisoSemConfirmacao(doc: NfeDocumento): Ocorrencia {
  if (doc.envioIncerto) return AVISO_ENVIO_INCERTO;
  return {
    codigo: 'ENVIO_SEM_CONFIRMACAO',
    mensagem: 'A função de emissão não respondeu, e o envio pode ter chegado à Notaas. Nada será reenviado; consulte o status ou concilie se o documento não se resolver.',
  };
}

async function aplicarResultadoEmissao(
  tx: Tx,
  ator: AtorNfe,
  documentoId: string,
  r: ResultadoEmissaoGateway,
  avisos: Ocorrencia[],
  modoGateway: GatewayNfe['modo'],
): Promise<NfeDocumento> {
  // Sempre relê o documento travado: o que vale é o que a Edge gravou, não a
  // resposta (ou a falta dela) que chegou até aqui.
  const antes = (await documentoPorId(tx, documentoId, true))!;

  // Avisos saem do resultado, quem quer que tenha gravado (a Edge grava
  // primeiro; aqui é a reserva).
  // tpAmb diferente do ambiente do documento é alerta. Nulo é "não
  // informado": aviso, nunca alerta.
  const alertaAmbiente = r.tipo === 'aceita' && ambienteDiverge(antes.ambiente, r.tpAmb);
  if (r.tipo === 'aceita' && r.tpAmb === null) {
    avisos.push({ codigo: 'AMBIENTE_NAO_INFORMADO', mensagem: 'A Notaas não informou o ambiente (tpAmb) no envio. Use "Consultar status" para confirmá-lo.' });
  }
  if (alertaAmbiente && r.tipo === 'aceita') {
    // A Notaas não confirmou o ambiente do documento: o projeto na Notaas pode
    // estar no ambiente errado. A nota existe e o invoiceId é mantido, mas
    // as emissões novas ficam bloqueadas (autorizacaoEmissao) até análise.
    avisos.push(r.tpAmb === 1
      ? { codigo: 'ALERTA_AMBIENTE_PRODUCAO', mensagem: 'A Notaas respondeu tpAmb = 1 (produção) para um documento de homologação. Verifique o ambiente do projeto na Notaas antes de qualquer nova emissão.' }
      : { codigo: 'ALERTA_AMBIENTE_HOMOLOGACAO', mensagem: 'A Notaas respondeu tpAmb = 2 (homologação) para um documento de produção. Verifique o ambiente do projeto na Notaas antes de qualquer nova emissão.' });
    console.error(`[nfe] tpAmb = ${r.tpAmb} para documento de ${antes.ambiente}`, documentoId);
  }
  if (r.tipo === 'recusada' && r.retryAfterSegundos) {
    avisos.push({ codigo: 'LIMITE_REQUISICOES', mensagem: `A Notaas pediu para aguardar ${r.retryAfterSegundos} s antes de nova tentativa.` });
  }
  const preserva = () => {
    if (r.tipo === 'incerta') avisos.push(avisoSemConfirmacao(antes));
    return antes;
  };
  // Só grava sobre o documento que ainda não recebeu retorno. Com o gateway
  // edge, a própria Edge já gravou (invoiceId/erro/incerto) e isto não faz nada.
  if (antes.status !== 'submitting' || antes.invoiceId !== null) return antes;
  // A Edge não enviou nada por este pedido: não há o que registrar.
  if (r.tipo === 'ignorada') return antes;
  // Envio incerto já registrado: só um invoiceId o resolve.
  if (antes.envioIncerto && r.tipo !== 'aceita') return preserva();
  // Processamento da Edge ainda travado (em curso, ou ela caiu antes de
  // registrar). Só o invoiceId que ela devolveu sem conseguir gravar é
  // aplicado aqui; o resto fica bloqueado para conciliação.
  if (antes.envioProcessandoEm !== null && r.tipo !== 'aceita') return preserva();

  let mudanca: Partial<typeof nfeDocumentos.$inferInsert>;
  let evento: string;
  switch (r.tipo) {
    case 'aceita':
      mudanca = {
        invoiceId: r.invoiceId,
        status: r.status,
        envioIncerto: false,
        envioProcessandoEm: null,
        retornoApi: { tipo: r.tipo, status: r.status, tpAmb: r.tpAmb, criadaEm: r.criadaEm ?? null, alertaAmbiente },
        ...(r.tpAmb !== null ? { tpAmb: r.tpAmb } : {}),
      };
      evento = alertaAmbiente ? (r.tpAmb === 1 ? 'NFE_ALERTA_AMBIENTE_PRODUCAO' : 'NFE_ALERTA_AMBIENTE_HOMOLOGACAO') : 'NFE_ENVIO_ACEITO';
      break;
    case 'rejeitada':
    case 'recusada':
      mudanca = {
        status: 'error',
        envioIncerto: false,
        envioProcessandoEm: null,
        motivo: sanitizaTexto(r.mensagem),
        erroDetalhes: {
          origem: 'envio',
          tipo: r.tipo,
          httpStatus: r.httpStatus,
          codigo: r.tipo === 'rejeitada' ? sanitizaTexto(r.codigo, 100) : null,
          mensagem: sanitizaTexto(r.mensagem),
          campos: r.tipo === 'rejeitada' ? (r.campos ?? []).slice(0, 50).map((c) => sanitizaTexto(c, 200)) : [],
          retryAfterSegundos: r.tipo === 'recusada' ? (r.retryAfterSegundos ?? null) : null,
        },
      };
      evento = 'NFE_ERRO';
      break;
    case 'incerta':
      if (modoGateway === 'edge') {
        // Sem resposta da Edge, mas o documento (travado aqui) não tem
        // marcador de processamento nem resultado: a Edge NÃO adquiriu o envio,
        // e toda chamada à Notaas é precedida dessa aquisição. E, com o status
        // saindo de submitting nesta transação, ela não adquire mais. É certo
        // que nada foi enviado: erro, com reenvio explícito liberado.
        mudanca = {
          status: 'error',
          envioIncerto: false,
          motivo: 'A função de emissão não respondeu e não chegou a enviar a NF-e à Notaas.',
          erroDetalhes: {
            origem: 'envio',
            tipo: 'sem_resposta_edge',
            motivo: r.motivo,
            httpStatus: r.httpStatus ?? null,
            prova: 'processamento_nao_adquirido',
            mensagem: sanitizaTexto(r.mensagem),
          },
        };
        evento = 'NFE_ERRO';
        avisos.push({ codigo: 'EMISSAO_NAO_REALIZADA', mensagem: 'A função de emissão não respondeu e não chegou a enviar a NF-e. Nada foi emitido; use "Reenviar após erro" para uma nova tentativa.' });
        break;
      }
      // Gateway sem o protocolo do marcador (mock de teste): não há prova de
      // nada, então fica incerto e bloqueado.
      mudanca = {
        envioIncerto: true,
        envioProcessandoEm: null,
        erroDetalhes: {
          origem: 'envio',
          tipo: 'incerta',
          motivo: r.motivo,
          httpStatus: r.httpStatus ?? null,
          mensagem: sanitizaTexto(r.mensagem),
        },
      };
      evento = 'NFE_ENVIO_INCERTO';
      avisos.push(AVISO_ENVIO_INCERTO);
      break;
  }

  const [depois] = await tx
    .update(nfeDocumentos)
    .set({ ...mudanca, updatedAt: sql`now()` })
    .where(eq(nfeDocumentos.id, documentoId))
    .returning();
  await tx.insert(auditLogs).values(
    auditoria(ator, 'UPDATE', documentoId, { status: antes.status }, {
      evento,
      status: depois.status,
      invoice_id: depois.invoiceId,
      envio_incerto: depois.envioIncerto,
      tentativa: depois.tentativa,
      ...(r.tipo !== 'aceita' ? { detalhe: sanitizaTexto(r.mensagem, 200) } : {}),
    }),
  );
  return depois;
}

// ── Status ───────────────────────────────────────────────────────────────────

export interface ResultadoStatusNfe {
  documento: ResumoDocumentoNfe;
  alterado: boolean;
  avisos: Ocorrencia[];
}

type AplicacaoStatus = { tipo: 'ok'; doc: NfeDocumento; alterado: boolean } | { tipo: 'conflito' };

/**
 * Aplica o status externo ao documento TRAVADO, pela regra única de
 * _shared/nfe-estado.ts (a mesma das Edges nfe-status e nfe-webhook): status
 * só anda para a frente e os dados da autorização são gravados uma vez. Com o
 * gateway edge, a Edge já aplicou e isto chega em "igual" sem auditoria nova.
 */
async function aplicarStatusExterno(
  tx: Tx,
  ator: AtorNfe,
  antes: NfeDocumento,
  r: Extract<ResultadoStatusGateway, { tipo: 'ok' }>,
  avisos: Ocorrencia[],
): Promise<AplicacaoStatus> {
  // Chave de acesso que já é de outro documento: dado externo conflitante.
  // Não grava nada (nem mascara como conflito de tentativa).
  if (r.chaveAcesso) {
    const [outro] = await tx
      .select({ id: nfeDocumentos.id })
      .from(nfeDocumentos)
      .where(and(eq(nfeDocumentos.chaveAcesso, r.chaveAcesso), ne(nfeDocumentos.id, antes.id)))
      .limit(1);
    if (outro) return { tipo: 'conflito' };
  }

  const retorno = antes.retornoApi as { tpAmb?: unknown } | null;
  const tpAmbConhecido = retorno?.tpAmb === 1 || retorno?.tpAmb === 2 ? retorno.tpAmb : null;
  const plano = planejaInforme({ ...antes, tpAmbConhecido }, {
    origem: 'status',
    status: r.status,
    tpAmb: r.tpAmb,
    numero: r.numero,
    serie: r.serie,
    chaveAcesso: r.chaveAcesso,
    protocolo: r.protocolo,
    codigoStatus: r.codigoStatus,
    motivo: r.motivo,
    dataAutorizacao: r.dataAutorizacao,
    valorTotal: r.valorTotal,
    valorProdutos: r.valorProdutos,
    valorTributos: r.valorTributos,
    mensagemErro: r.mensagemErro,
  });
  avisos.push(...plano.avisos);
  if (plano.alertaAmbiente) console.error(`[nfe] status com tpAmb = ${r.tpAmb} para documento de ${antes.ambiente}`, antes.id);

  const m = plano.mudanca;
  const set: Partial<typeof nfeDocumentos.$inferInsert> = { statusConsultadoEm: new Date() };
  if (m.status) set.status = m.status;
  if (m.numero !== undefined) set.numero = m.numero;
  if (m.serie !== undefined) set.serie = m.serie;
  if (m.chaveAcesso !== undefined) set.chaveAcesso = m.chaveAcesso;
  if (m.protocolo !== undefined) set.protocolo = m.protocolo;
  if (m.codigoStatus !== undefined) set.codigoStatus = m.codigoStatus;
  if (m.motivo !== undefined) set.motivo = m.motivo;
  if (m.tpAmb !== undefined) set.tpAmb = m.tpAmb;
  if (m.emitidaEm !== undefined) set.emitidaEm = new Date(m.emitidaEm);
  if (m.valorTotal !== undefined) set.valorTotal = m.valorTotal;
  if (m.valorProdutos !== undefined) set.valorProdutos = m.valorProdutos;
  if (m.valorTributos !== undefined) set.valorTributos = m.valorTributos;
  if (m.erroDetalhes !== undefined) set.erroDetalhes = m.erroDetalhes;
  if (m.envioIncerto === false) set.envioIncerto = false;
  if (m.liberaProcessamento) set.envioProcessandoEm = null;

  const [depois] = await tx
    .update(nfeDocumentos)
    .set({ ...set, updatedAt: sql`now()` })
    .where(eq(nfeDocumentos.id, antes.id))
    .returning();

  if (plano.evento && Object.keys(m).length > 0) {
    await tx.insert(auditLogs).values(
      auditoria(ator, 'UPDATE', antes.id, { status: antes.status }, {
        evento: plano.evento,
        origem: 'status',
        status: depois.status,
        invoice_id: depois.invoiceId,
        codigo_status: depois.codigoStatus,
        tentativa: depois.tentativa,
        ...(m.tpAmb !== undefined ? { tp_amb: m.tpAmb } : {}),
        ...(plano.alertaAmbiente ? { alerta_ambiente: true, tp_amb: r.tpAmb } : {}),
        ...(plano.divergencias.length ? { divergencias: plano.divergencias } : {}),
      }),
    );
    // Efeito na venda: NENHUM, nos dois ambientes. Decisão de negócio — a
    // NF-e não mexe na venda (APROVADA continua APROVADA; sem estoque, sem
    // contas a receber). A ligação "NF-e de produção autorizada → venda
    // FATURADA" NÃO entrou na Etapa 9: só com decisão e autorização próprias.
  }
  if (plano.autorizacaoConfirmada) await validarConfiguracao(tx, ator, antes.id, antes.ambiente);
  return { tipo: 'ok', doc: depois, alterado: depois.status !== antes.status };
}

/**
 * Primeira NF-e autorizada no ambiente da configuração ativa (cStat 100/150,
 * tpAmb do ambiente, chave gravada): o emitente está comprovadamente certo
 * NESTE ambiente. Só vira uma vez — a condição fica no WHERE; trocar de
 * ambiente zera a validação (gatilho da 0019).
 */
async function validarConfiguracao(tx: Tx, ator: AtorNfe, documentoId: string, ambiente: string) {
  const [cfg] = await tx
    .update(fiscalConfiguracoes)
    .set({ configuracaoValidada: true, validadaEm: new Date(), updatedAt: sql`now()` })
    .where(and(
      eq(fiscalConfiguracoes.ativo, true),
      eq(fiscalConfiguracoes.ambiente, ambiente),
      eq(fiscalConfiguracoes.configuracaoValidada, false),
    ))
    .returning({ id: fiscalConfiguracoes.id });
  if (!cfg) return;
  await tx.insert(auditLogs).values({
    ...auditoria(ator, 'UPDATE', cfg.id, { configuracao_validada: false }, {
      evento: 'NFE_CONFIGURACAO_VALIDADA',
      configuracao_validada: true,
      ambiente,
      nfe_documento_id: documentoId,
      origem: 'status',
    }),
    tabela: 'fiscal_configuracoes',
  });
}

const AVISOS_SITUACAO: Partial<Record<SituacaoNfe, Ocorrencia>> = {
  AGUARDANDO_ENVIO: { codigo: 'SEM_INVOICE', mensagem: 'Documento ainda sem invoiceId da Notaas; não há o que consultar.' },
  EM_PROCESSAMENTO_OU_CONCILIACAO: {
    codigo: 'EM_PROCESSAMENTO',
    mensagem: 'O envio desta tentativa está em andamento (ou foi interrompido há pouco). Nada será reenviado; consulte de novo em alguns minutos.',
  },
  CONCILIACAO_NECESSARIA: {
    codigo: 'CONCILIACAO_NECESSARIA',
    mensagem: 'Não há confirmação da Notaas para esta tentativa. Procure a nota no painel da Notaas e concilie; nada será reenviado automaticamente.',
  },
  ERRO_CONFIRMADO: { codigo: 'ERRO_CONFIRMADO', mensagem: 'Esta tentativa terminou em erro sem chegar a ter invoiceId.' },
};

/** Avisos de um documento sem invoiceId: nada é consultado na Notaas. */
function avisosSemInvoice(doc: NfeDocumento): Ocorrencia[] {
  const avisos: Ocorrencia[] = [];
  if (doc.envioIncerto) avisos.push(AVISO_ENVIO_INCERTO);
  const porSituacao = AVISOS_SITUACAO[situacaoDocumento(doc)];
  if (porSituacao) avisos.push(porSituacao);
  return avisos;
}

const CONFLITO_CHAVE = 'A Notaas informou uma chave de acesso que já pertence a outro documento. Nada foi gravado; análise manual necessária.';

export async function consultarStatusNfeServico(ctx: ContextoNfe, documentoId: string): Promise<ResultadoNfe<ResultadoStatusNfe>> {
  if (!UUID.test(documentoId ?? '')) return erro('PARAMETRO_INVALIDO', 'Documento inválido.');
  const doc = await documentoPorId(ctx.db, documentoId);
  if (!doc) return erro('DOCUMENTO_NAO_ENCONTRADO', 'Documento fiscal não encontrado.');
  // Consultar vale para os dois ambientes (só lê; o estado real é sempre registrado).
  if (!ehAmbienteNfe(doc.ambiente)) return erro('ESTADO_NAO_PERMITE', 'Documento com ambiente desconhecido.');
  // Sem invoiceId não há o que consultar — e consultar nunca vira reenvio.
  if (!doc.invoiceId) return { success: true, data: { documento: resumo(doc), alterado: false, avisos: avisosSemInvoice(doc) } };

  const r = await consultarPeloGateway(ctx.gateway, doc.id, doc.invoiceId);
  if (r.tipo === 'sem_invoice') {
    const atual = (await documentoPorId(ctx.db, doc.id))!;
    return { success: true, data: { documento: resumo(atual), alterado: false, avisos: avisosSemInvoice(atual) } };
  }
  if (r.tipo !== 'ok') {
    if (r.tipo === 'falha' && r.conflito) return erro('DADOS_EXTERNOS_CONFLITANTES', CONFLITO_CHAVE);
    return erro('CONFERENCIA_EXTERNA_FALHOU', r.tipo === 'nao_encontrada'
      ? 'A Notaas não encontrou esta nota.'
      : 'Não foi possível consultar o status agora. Tente novamente em instantes.');
  }

  const avisos: Ocorrencia[] = [];
  try {
    const aplicacao = await ctx.db.transaction(async (tx) => {
      const travado = (await documentoPorId(tx, doc.id, true))!;
      return aplicarStatusExterno(tx, ctx.ator, travado, r, avisos);
    });
    if (aplicacao.tipo === 'conflito') return erro('DADOS_EXTERNOS_CONFLITANTES', CONFLITO_CHAVE);
    return { success: true, data: { documento: resumo(aplicacao.doc), alterado: aplicacao.alterado, avisos } };
  } catch (err) {
    // error → issued com uma tentativa posterior já ativa: duas notas para a
    // mesma venda. O banco barra (índice único); precisa de análise humana.
    if (violou(err, IDX_ORIGEM_ATIVA)) {
      return erro('CONFLITO_TENTATIVA_POSTERIOR', 'A Notaas autorizou uma tentativa anterior, mas já existe outra tentativa ativa para esta venda. Análise manual necessária.');
    }
    throw err;
  }
}

// ── Reenvio após erro ────────────────────────────────────────────────────────

export interface ResultadoReenvioNfe {
  /**
   * NOVA_TENTATIVA        a anterior está em erro definitivo; t(n+1) criada e enviada;
   * ANTERIOR_AUTORIZADA   a Notaas informou que a anterior foi autorizada — nada criado.
   */
  resultado: 'NOVA_TENTATIVA' | 'ANTERIOR_AUTORIZADA';
  anterior: ResumoDocumentoNfe;
  novaTentativa: ResumoDocumentoNfe | null;
  avisos: Ocorrencia[];
}

/**
 * Reenvio = NOVA tentativa t(n+1) com os dados ATUAIS da venda, e só se eles
 * forem exatamente os que a pessoa conferiu: `payloadHashConfirmado` é o hash
 * devolvido pela preparação que ela viu (o mesmo SHA-256 do JSON canônico da
 * emissão). O servidor prepara de novo com a venda travada, recalcula e
 * compara; diferente → HASH_DIVERGENTE, nada criado, nada enviado.
 */
export async function reenviarNfeAposErroServico(
  ctx: ContextoNfe,
  documentoId: string,
  motivo: string,
  payloadHashConfirmado: string,
  ambienteConfirmado?: string,
): Promise<ResultadoNfe<ResultadoReenvioNfe>> {
  if (!UUID.test(documentoId ?? '')) return erro('PARAMETRO_INVALIDO', 'Documento inválido.');
  const motivoLimpo = sanitizaTexto(typeof motivo === 'string' ? motivo.replace(/\s+/g, ' ') : '', 500) ?? '';
  if (!motivoLimpo) return erro('MOTIVO_OBRIGATORIO', 'Informe o motivo do reenvio.');
  // Sem o hash da prévia não há o que confirmar (e o esperado nunca é revelado).
  if (typeof payloadHashConfirmado !== 'string' || !HASH.test(payloadHashConfirmado)) {
    return erro('PARAMETRO_INVALIDO', 'Identificador da preparação inválido. Revise a NF-e novamente antes de reenviar.');
  }
  if (ctx.gateway.modo === 'desativado') {
    return erro('INTEGRACAO_DESATIVADA', 'A emissão com a Notaas ainda não está habilitada neste ambiente.');
  }
  const autorizacao = await autorizacaoEmissao<ResultadoReenvioNfe>(ctx);
  if ('erro' in autorizacao) return autorizacao.erro;

  const anterior = await documentoPorId(ctx.db, documentoId);
  if (!anterior) return erro('DOCUMENTO_NAO_ENCONTRADO', 'Documento fiscal não encontrado.');
  const recusa = motivoRecusaReenvio(anterior);
  if (recusa) return erro('ESTADO_NAO_PERMITE', recusa);

  // Conferência antecipada (só leitura): se a venda já mudou desde a prévia,
  // para aqui — sem consultar a Notaas nem tocar na tentativa anterior. A
  // conferência que vale é a de dentro da transação, com a venda travada.
  const previa = await carregarOrigemVenda(ctx.db, anterior.origemId);
  if (previa) {
    const agora = prepararNfeVenda(previa, ctx.regras);
    if (agora.bloqueios.length > 0 || !agora.payloadHash) {
      return erro('BLOQUEIOS_FISCAIS', 'A NF-e tem pendências que impedem o reenvio.', agora.bloqueios);
    }
    if (agora.payloadHash !== payloadHashConfirmado) return erro('HASH_DIVERGENTE', DADOS_ALTERADOS_REENVIO);
    const recusaAmb = recusaAmbienteDaEmissao<ResultadoReenvioNfe>(agora.snapshot.emitente!.ambiente, autorizacao.producaoLiberada, ambienteConfirmado);
    if (recusaAmb) return recusaAmb;
  }

  // Conferência externa: a Notaas reprocessa sozinha, e uma nota "em erro"
  // pode ter sido autorizada depois. Sem essa checagem, t2 geraria uma
  // segunda NF-e para a mesma venda.
  const avisos: Ocorrencia[] = [];
  if (anterior.invoiceId) {
    const r = await consultarPeloGateway(ctx.gateway, anterior.id, anterior.invoiceId);
    if (r.tipo !== 'ok') {
      return erro('CONFERENCIA_EXTERNA_FALHOU', 'Não foi possível confirmar na Notaas a situação da tentativa anterior; o reenvio não foi feito.');
    }
    if (r.status === 'issued') {
      const aplicacao = await ctx.db.transaction(async (tx) => {
        const travado = (await documentoPorId(tx, anterior.id, true))!;
        return aplicarStatusExterno(tx, ctx.ator, travado, r, avisos);
      });
      if (aplicacao.tipo === 'conflito') return erro('DADOS_EXTERNOS_CONFLITANTES', CONFLITO_CHAVE);
      return { success: true, data: { resultado: 'ANTERIOR_AUTORIZADA', anterior: resumo(aplicacao.doc), novaTentativa: null, avisos } };
    }
    if (r.status === 'queued' || r.status === 'processing') {
      return erro('PROVEDOR_AINDA_PROCESSANDO', 'A Notaas ainda está processando a tentativa anterior; aguarde o resultado antes de reenviar.');
    }
    if (r.status !== 'error') {
      return erro('ESTADO_NAO_PERMITE', `A Notaas informa a tentativa anterior como "${r.status}"; reenvio não permitido.`);
    }
    await ctx.db.update(nfeDocumentos).set({ statusConsultadoEm: new Date() }).where(eq(nfeDocumentos.id, anterior.id));
  }

  type Decisao = { tipo: 'criado'; doc: NfeDocumento } | { tipo: 'existente'; doc: NfeDocumento } | { tipo: 'erro'; r: ResultadoNfe<ResultadoReenvioNfe> };
  let decisao: Decisao;
  try {
    decisao = await ctx.db.transaction(async (tx): Promise<Decisao> => {
      // Mesma ordem de travas da emissão (venda, depois documento).
      await tx.select({ id: vendas.id }).from(vendas).where(eq(vendas.id, anterior.origemId)).for('update');
      const travado = (await documentoPorId(tx, anterior.id, true))!;
      const recusaAgora = motivoRecusaReenvio(travado);
      if (recusaAgora) return { tipo: 'erro', r: erro('ESTADO_NAO_PERMITE', recusaAgora) };

      const [sucessora] = await tx.select().from(nfeDocumentos).where(eq(nfeDocumentos.documentoAnteriorId, travado.id)).limit(1);
      if (sucessora) return { tipo: 'existente', doc: sucessora };
      const ativo = await documentoAtivoDaVenda(tx, travado.origemId);
      if (ativo) return { tipo: 'erro', r: erro('ESTADO_NAO_PERMITE', 'Já existe NF-e ativa para esta venda.') };

      // Nova preparação com os dados ATUAIS (cadastro pode ter sido corrigido).
      const origem = await carregarOrigemVenda(tx, travado.origemId);
      if (!origem) return { tipo: 'erro', r: erro('VENDA_NAO_ENCONTRADA', 'Venda não encontrada.') };
      const prep = prepararNfeVenda(origem, ctx.regras);
      if (prep.bloqueios.length > 0 || !prep.payload || !prep.payloadHash) {
        return { tipo: 'erro', r: erro('BLOQUEIOS_FISCAIS', 'A NF-e tem pendências que impedem o reenvio.', prep.bloqueios) };
      }
      // O que vai para t(n+1) é exatamente o que foi conferido na prévia.
      if (prep.payloadHash !== payloadHashConfirmado) {
        return { tipo: 'erro', r: erro('HASH_DIVERGENTE', DADOS_ALTERADOS_REENVIO) };
      }
      // t(n+1) nasce no ambiente da configuração ATIVA, que pode ser outro que
      // o da anterior (ex.: anterior em erro na homologação, sem efeito fiscal).
      const recusaAmb = recusaAmbienteDaEmissao<ResultadoReenvioNfe>(prep.snapshot.emitente!.ambiente, autorizacao.producaoLiberada, ambienteConfirmado);
      if (recusaAmb) return { tipo: 'erro', r: recusaAmb };

      const [doc] = await tx
        .insert(nfeDocumentos)
        .values({
          origemTipo: 'venda',
          origemId: travado.origemId,
          tentativa: travado.tentativa + 1,
          documentoAnteriorId: travado.id,
          status: 'submitting',
          solicitadoPor: ctx.ator.userId,
          ...colunasDoSnapshot(prep),
        })
        .returning();
      await tx.insert(auditLogs).values(
        auditoria(ctx.ator, 'INSERT', doc.id, { documento_anterior_id: travado.id, status_anterior: travado.status }, {
          evento: 'NFE_NOVA_TENTATIVA',
          venda_id: travado.origemId,
          tentativa: doc.tentativa,
          documento_anterior_id: travado.id,
          chave_idempotencia: doc.chaveIdempotencia,
          payload_hash: doc.payloadHash,
          motivo: motivoLimpo,
        }),
      );
      return { tipo: 'criado', doc };
    });
  } catch (err) {
    if (violou(err, UQ_DOCUMENTO_ANTERIOR, UQ_CHAVE_IDEMPOTENCIA, IDX_ORIGEM_ATIVA)) {
      const [sucessora] = await ctx.db.select().from(nfeDocumentos).where(eq(nfeDocumentos.documentoAnteriorId, anterior.id)).limit(1);
      if (sucessora) decisao = { tipo: 'existente', doc: sucessora };
      else throw err;
    } else {
      throw err;
    }
  }

  if (decisao.tipo === 'erro') return decisao.r;
  if (decisao.tipo === 'existente') {
    const suc = decisao.doc;
    // Já enviada (ex.: clique duplo): devolve a que existe, sem enviar de novo.
    if (!(suc.status === 'submitting' && suc.envioIniciadoEm === null)) {
      return { success: true, data: { resultado: 'NOVA_TENTATIVA', anterior: resumo(anterior), novaTentativa: resumo(suc), avisos } };
    }
    // Criada por um pedido que caiu antes de enviar: só retoma se for o
    // conteúdo que esta pessoa conferiu.
    if (suc.payloadHash !== payloadHashConfirmado) return erro('HASH_DIVERGENTE', DADOS_ALTERADOS_REENVIO);
  }

  const envio = await enviarDocumento(ctx, decisao.doc.id);
  if (!envio.success) return envio;
  const anteriorAtual = (await documentoPorId(ctx.db, anterior.id))!;
  return {
    success: true,
    data: { resultado: 'NOVA_TENTATIVA', anterior: resumo(anteriorAtual), novaTentativa: envio.data.documento, avisos: [...avisos, ...envio.data.avisos] },
  };
}

const DADOS_ALTERADOS_REENVIO = 'Os dados da venda foram alterados desde a última preparação. Revise a NF-e novamente antes de reenviar.';

/**
 * Por que a tentativa não admite reenvio (null = admite). O ambiente da NOVA
 * tentativa é o da configuração ativa e é conferido no reenvio (travas e
 * confirmação), não aqui.
 */
export function motivoRecusaReenvio(doc: NfeDocumento): string | null {
  if (!ehAmbienteNfe(doc.ambiente)) return 'Documento com ambiente desconhecido.';
  switch (doc.status) {
    case 'error':
      return null;
    case 'issued':
      return 'NF-e autorizada não pode ser reenviada.';
    case 'submitting':
      return doc.envioIncerto || doc.envioProcessandoEm !== null
        ? 'O envio desta tentativa não foi confirmado. Confira no painel da Notaas e concilie; reenvio só depois da conciliação.'
        : 'Esta tentativa ainda está sendo enviada.';
    case 'queued':
    case 'processing':
      return 'Esta tentativa ainda está em processamento na Notaas.';
    default:
      return `Documento em "${doc.status}" não admite reenvio.`;
  }
}

// ── Conciliação manual ───────────────────────────────────────────────────────
//
// Conciliação descobre o resultado da tentativa EXISTENTE; não emite nada.
// Só vale para documento enviado e sem invoiceId cuja situação derivada seja
// CONCILIACAO_NECESSARIA (envio incerto, ou execução sem resultado há mais que
// LIMITE_EXECUCAO_EDGE_MS — antes disso a Edge ainda pode estar trabalhando).
//
//   VINCULAR_INVOICE       o operador achou a nota no painel da Notaas e informa
//                          SÓ o invoiceId. A Edge nfe-conciliar consulta a Notaas
//                          e vincula apenas com evidência de que a nota é deste
//                          documento; status e dados fiscais vêm da Notaas.
//   CONFIRMAR_INEXISTENTE  o operador confirmou que a nota NÃO existe. A tentativa
//                          vai para `error` (histórico preservado) e a próxima é
//                          uma NOVA tentativa, pelo reenvio explícito. Recusado se
//                          houver entrega de webhook sem documento desde o envio
//                          (pode ser justamente a nota perdida).

export type DecisaoConciliacao = { tipo: 'VINCULAR_INVOICE'; invoiceId: string } | { tipo: 'CONFIRMAR_INEXISTENTE' };

export interface ResultadoConciliacaoNfe {
  /**
   * CONCILIADA         nota encontrada e vinculada; estado real aplicado;
   * RESOLVIDA_SEM_NFE  tentativa encerrada em error; nova tentativa só por reenvio.
   */
  resultado: 'CONCILIADA' | 'RESOLVIDA_SEM_NFE';
  documento: ResumoDocumentoNfe;
  avisos: Ocorrencia[];
}

const INVOICE_ID = /^[A-Za-z0-9_-]{8,100}$/;

/**
 * Por que a tentativa não pode ser conciliada (null = pode). Produção exige
 * a trava NFE_PRODUCAO_AUTORIZADA do Worker (`producaoLiberada`); a Edge
 * nfe-conciliar confere a dela.
 */
export function motivoRecusaConciliacao(doc: NfeDocumento, producaoLiberada = false): string | null {
  const recusaAmb = recusaAmbiente(doc.ambiente, producaoLiberada);
  if (recusaAmb) return recusaAmb;
  if (doc.status !== 'submitting' || doc.invoiceId !== null || doc.envioIniciadoEm === null) {
    return 'Só uma tentativa enviada e ainda sem invoiceId pode ser conciliada.';
  }
  if (situacaoDocumento(doc) !== 'CONCILIACAO_NECESSARIA') {
    return 'O envio desta tentativa ainda pode estar em andamento. Aguarde alguns minutos e consulte o status antes de conciliar.';
  }
  return null;
}

export async function conciliarNfeServico(
  ctx: ContextoNfe,
  documentoId: string,
  decisao: DecisaoConciliacao,
  motivo: string,
): Promise<ResultadoNfe<ResultadoConciliacaoNfe>> {
  if (!UUID.test(documentoId ?? '')) return erro('PARAMETRO_INVALIDO', 'Documento inválido.');
  const motivoLimpo = sanitizaTexto(typeof motivo === 'string' ? motivo.replace(/\s+/g, ' ') : '', 500) ?? '';
  if (!motivoLimpo) return erro('MOTIVO_OBRIGATORIO', 'Informe o motivo da conciliação.');
  if (decisao?.tipo !== 'VINCULAR_INVOICE' && decisao?.tipo !== 'CONFIRMAR_INEXISTENTE') return erro('PARAMETRO_INVALIDO', 'Decisão de conciliação inválida.');

  const doc = await documentoPorId(ctx.db, documentoId);
  if (!doc) return erro('DOCUMENTO_NAO_ENCONTRADO', 'Documento fiscal não encontrado.');
  const producaoLiberada = ctx.producaoAutorizada === true;
  const recusa = motivoRecusaConciliacao(doc, producaoLiberada);
  if (recusa) return erro('CONCILIACAO_NAO_PERMITIDA', recusa);

  if (decisao.tipo === 'VINCULAR_INVOICE') {
    const invoiceId = typeof decisao.invoiceId === 'string' ? decisao.invoiceId.trim() : '';
    if (!INVOICE_ID.test(invoiceId)) return erro('PARAMETRO_INVALIDO', 'Identificador da nota (invoiceId) inválido.');
    if (ctx.gateway.modo === 'desativado') return erro('INTEGRACAO_DESATIVADA', 'A integração com a Notaas ainda não está habilitada neste ambiente.');
    const r = await conciliarPeloGateway(ctx.gateway, { documentoId: doc.id, invoiceId, motivo: motivoLimpo, usuarioId: ctx.ator.userId });
    if (r.tipo === 'falha') return erro('CONFERENCIA_EXTERNA_FALHOU', 'Não foi possível consultar a Notaas agora; nada foi alterado.');
    if (r.tipo === 'recusada') {
      const codigo: CodigoErroNfe = r.motivo === 'evidencia_insuficiente' || r.motivo === 'nao_encontrada' ? 'EVIDENCIA_INSUFICIENTE' : 'CONCILIACAO_NAO_PERMITIDA';
      const verificacoes = r.verificacoes?.length ? ` (não conferiu: ${r.verificacoes.join(', ')})` : '';
      return erro(codigo, `${sanitizaTexto(r.mensagem, 300)}${verificacoes}`);
    }
    const atual = (await documentoPorId(ctx.db, doc.id))!;
    const avisos: Ocorrencia[] = r.configuracaoValidada
      ? [{ codigo: 'CONFIGURACAO_VALIDADA', mensagem: 'Primeira NF-e autorizada neste ambiente: configuração fiscal validada.' }]
      : [];
    return { success: true, data: { resultado: 'CONCILIADA', documento: resumo(atual), avisos } };
  }

  // CONFIRMAR_INEXISTENTE — tudo numa transação, com o documento travado.
  const r = await ctx.db.transaction(async (tx): Promise<ResultadoNfe<ResultadoConciliacaoNfe>> => {
    const travado = (await documentoPorId(tx, doc.id, true))!;
    const recusaAgora = motivoRecusaConciliacao(travado, producaoLiberada);
    if (recusaAgora) return erro('CONCILIACAO_NAO_PERMITIDA', recusaAgora);

    const [orfaos] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(nfeEventos)
      .where(and(
        isNull(nfeEventos.nfeDocumentoId),
        gte(nfeEventos.recebidoEm, sql`${travado.envioIniciadoEm!.toISOString()}::timestamptz - interval '1 minute'`),
        // evento de uma nota que já tem documento não é "nota perdida"
        sql`not exists (select 1 from ${nfeDocumentos} d where d.invoice_id = ${nfeEventos.invoiceId})`,
      ));
    if (orfaos.n > 0) {
      return erro('EVENTOS_ORFAOS_PENDENTES', `Há ${orfaos.n} evento(s) da Notaas sem documento recebidos desde este envio. Confira se um deles é esta nota (vincule o invoiceId) antes de declarar que ela não existe.`);
    }

    const [depois] = await tx
      .update(nfeDocumentos)
      .set({
        status: 'error',
        envioIncerto: false,
        envioProcessandoEm: null,
        motivo: 'Conciliação: NF-e inexistente na Notaas (confirmado manualmente).',
        erroDetalhes: {
          origem: 'conciliacao',
          decisao: 'CONFIRMAR_INEXISTENTE',
          motivo: motivoLimpo,
          confirmadoPor: ctx.ator.userId,
          estadoAnterior: {
            envioIncerto: travado.envioIncerto,
            processandoDesde: travado.envioProcessandoEm?.toISOString() ?? null,
            detalhes: travado.erroDetalhes ?? null,
          },
        },
        updatedAt: sql`now()`,
      })
      .where(and(eq(nfeDocumentos.id, travado.id), eq(nfeDocumentos.status, 'submitting'), isNull(nfeDocumentos.invoiceId)))
      .returning();
    await tx.insert(auditLogs).values(
      auditoria(ctx.ator, 'UPDATE', travado.id, { status: travado.status, envio_incerto: travado.envioIncerto, envio_processando: travado.envioProcessandoEm !== null }, {
        evento: 'NFE_CONCILIACAO_RESOLVIDA',
        decisao: 'CONFIRMAR_INEXISTENTE',
        motivo: motivoLimpo,
        status: depois.status,
        tentativa: depois.tentativa,
      }),
    );
    return {
      success: true,
      data: {
        resultado: 'RESOLVIDA_SEM_NFE',
        documento: resumo(depois),
        avisos: [{ codigo: 'NOVA_TENTATIVA_EXPLICITA', mensagem: 'Tentativa encerrada sem NF-e. Para emitir, use "Reenviar após erro": será criada uma nova tentativa.' }],
      },
    };
  });
  return r;
}
