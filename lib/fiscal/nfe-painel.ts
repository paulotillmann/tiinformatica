// Leitura da tela /nfe (E5): lista, detalhe, vendas elegíveis e visão da
// preparação. Só PROJEÇÃO do que o backend já decide:
//
//   - situação vem de situacaoDocumento (a mesma regra das Edges);
//   - o que a tela pode oferecer (consultar, conciliar, reenviar, emitir) vem
//     das MESMAS funções que as actions usam para recusar (motivoRecusaReenvio,
//     motivoRecusaConciliacao, bloqueios da preparação, gateway). A tela só
//     mostra; a action continua conferindo tudo de novo.
//
// Nada daqui devolve payload, snapshot, hash de envio de outra tentativa,
// segredo ou documento completo do cliente: o retorno de uma server action vai
// inteiro para o navegador.

import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { vendas } from '@/db/schema/vendas';
import { auditLogs } from '@/db/schema/audit-logs';
import { fiscalConfiguracoes, nfeDocumentos, STATUS_NFE_ATIVOS, type NfeDocumento, type StatusNfe } from '@/db/schema/fiscal';
import { STATUS_VENDA_EMITIVEL, TIPO_VENDA_EMITIVEL, type Ocorrencia } from './nfe-payload';
import { situacaoDocumento, type SituacaoNfe } from './nfe-status';
import {
  motivoRecusaConciliacao,
  motivoRecusaReenvio,
  type BancoNfe,
  type ResultadoPreparacaoNfe,
} from './nfe-servico';
import { CANCELAMENTO_DESABILITADO, EMISSAO_DESABILITADA, type GatewayNfe } from './nfe-gateway';
import { prazoCancelamento, recusaCancelamento } from '@/supabase/functions/_shared/nfe-cancelamento';
import { PRODUCAO_NAO_AUTORIZADA, recusaAmbiente } from '@/supabase/functions/_shared/ambiente-nfe';
import { motivoRecusaArquivos, motivoRecusaXmlCancelamento } from './nfe-arquivos';
import { planoEmail } from '@/supabase/functions/_shared/nfe-email';
import { emailSugerido, listarEnviosEmail, type EnvioEmailVisao } from './nfe-email';
import { EMAIL_DESABILITADO } from './nfe-gateway';

// ── Tipos da tela ────────────────────────────────────────────────────────────

export interface AcaoDisponivel {
  permitido: boolean;
  /** Por que não está disponível (texto para a tela). */
  motivo: string | null;
}

export interface AcoesDocumentoNfe {
  consultarStatus: AcaoDisponivel;
  conciliar: AcaoDisponivel;
  reenviar: AcaoDisponivel;
  /** Visualizar/imprimir/baixar o DANFE e baixar o XML autorizado. */
  arquivos: AcaoDisponivel;
  /** Pedir o cancelamento à SEFAZ (Etapa 7). */
  cancelar: AcaoDisponivel;
  /** Baixar o XML do evento de cancelamento (Etapa 9). */
  xmlCancelamento: AcaoDisponivel;
  /** Enviar DANFE e XML ao destinatário por e-mail (Etapa 8). */
  enviarEmail: AcaoDisponivel;
}

export interface TentativaNfeVisao {
  id: string;
  tentativa: number;
  status: StatusNfe;
  /** Ambiente do documento: homologacao | producao. */
  ambiente: string;
  situacao: SituacaoNfe;
  envioProcessando: boolean;
  envioIncerto: boolean;
  invoiceIdMascarado: string | null;
  numero: number | null;
  serie: number | null;
  chaveAcesso: string | null;
  protocolo: string | null;
  codigoStatus: number | null;
  /** cStat/xMotivo da SEFAZ, ou o erro resumido da tentativa (já sanitizado). */
  motivo: string | null;
  /** tpAmb informado pela Notaas: 1 produção, 2 homologação, null não informado. */
  tpAmb: 1 | 2 | null;
  valorTotal: string | null;
  emitidaEm: string | null;
  criadoEm: string;
  atualizadoEm: string;
  statusConsultadoEm: string | null;
  /** Fim do prazo legal de cancelamento (24 h após a autorização), se autorizada. */
  prazoCancelamentoAte: string | null;
  /** Pedido de cancelamento em aberto (aguardando a SEFAZ). */
  cancelamentoSolicitadoEm: string | null;
  canceladaEm: string | null;
  acoes: AcoesDocumentoNfe;
}

export interface LinhaPainelNfe {
  vendaId: string;
  vendaNumero: number | null;
  clienteNome: string | null;
  clienteDocumento: string | null;
  quantidadeTentativas: number;
  atual: TentativaNfeVisao;
}

export interface IndicadoresNfe {
  total: number;
  autorizadas: number;
  emProcessamento: number;
  comErro: number;
  conciliacaoNecessaria: number;
  canceladas: number;
}

export interface ConfiguracaoFiscalVisao {
  ambiente: string;
  validada: boolean;
  validadaEm: string | null;
}

export interface PainelNfe {
  linhas: LinhaPainelNfe[];
  indicadores: IndicadoresNfe;
  configuracao: ConfiguracaoFiscalVisao | null;
  emissaoHabilitada: boolean;
  podeConciliar: boolean;
  /** true quando há mais documentos do que o limite carregado. */
  truncado: boolean;
}

export type EventoNfe =
  | 'NFE_EMISSAO_INICIADA'
  | 'NFE_NOVA_TENTATIVA'
  | 'NFE_ENVIO_ACEITO'
  | 'NFE_ALERTA_AMBIENTE_PRODUCAO'
  | 'NFE_ALERTA_AMBIENTE_HOMOLOGACAO'
  | 'NFE_STATUS_ATUALIZADO'
  | 'NFE_DADOS_FISCAIS_COMPLEMENTADOS'
  | 'NFE_ERRO'
  | 'NFE_ENVIO_INCERTO'
  | 'NFE_CONCILIACAO_NECESSARIA'
  | 'NFE_CONCILIACAO_RESOLVIDA'
  | 'NFE_WEBHOOK_REJEITADO'
  | 'NFE_CONFIGURACAO_VALIDADA'
  | 'NFE_XML_ARMAZENADO'
  | 'NFE_DANFE_GERADO'
  | 'NFE_XML_BAIXADO'
  | 'NFE_XML_CANCELAMENTO_ARMAZENADO'
  | 'NFE_XML_CANCELAMENTO_BAIXADO'
  | 'NFE_CANCELAMENTO_SOLICITADO'
  | 'NFE_CANCELAMENTO_ACEITO'
  | 'NFE_CANCELAMENTO_RECUSADO'
  | 'NFE_CANCELAMENTO_INCERTO'
  | 'NFE_EMAIL_SOLICITADO'
  | 'NFE_EMAIL_ENVIADO'
  | 'NFE_EMAIL_RECUSADO'
  | 'NFE_EMAIL_INCERTO'
  | 'NFE_EMAIL_SEM_DESTINATARIO';

const EVENTOS_VISIVEIS = new Set<string>([
  'NFE_EMISSAO_INICIADA', 'NFE_NOVA_TENTATIVA', 'NFE_ENVIO_ACEITO', 'NFE_ALERTA_AMBIENTE_PRODUCAO', 'NFE_ALERTA_AMBIENTE_HOMOLOGACAO',
  'NFE_STATUS_ATUALIZADO', 'NFE_DADOS_FISCAIS_COMPLEMENTADOS', 'NFE_ERRO', 'NFE_ENVIO_INCERTO', 'NFE_CONCILIACAO_NECESSARIA',
  'NFE_CONCILIACAO_RESOLVIDA', 'NFE_WEBHOOK_REJEITADO', 'NFE_CONFIGURACAO_VALIDADA', 'NFE_XML_ARMAZENADO', 'NFE_DANFE_GERADO',
  'NFE_XML_BAIXADO', 'NFE_XML_CANCELAMENTO_ARMAZENADO', 'NFE_XML_CANCELAMENTO_BAIXADO',
  'NFE_CANCELAMENTO_SOLICITADO', 'NFE_CANCELAMENTO_ACEITO', 'NFE_CANCELAMENTO_RECUSADO', 'NFE_CANCELAMENTO_INCERTO',
  'NFE_EMAIL_SOLICITADO', 'NFE_EMAIL_ENVIADO', 'NFE_EMAIL_RECUSADO', 'NFE_EMAIL_INCERTO', 'NFE_EMAIL_SEM_DESTINATARIO',
]);

export interface EventoNfeVisao {
  data: string;
  evento: EventoNfe;
  tentativa: number | null;
  status: string | null;
  origem: string | null;
  autor: string | null;
}

export interface DetalheNfeVenda {
  venda: { id: string; numero: number | null; clienteNome: string | null; clienteDocumento: string | null; status: string; valorTotal: string };
  /** Mais recente primeiro. Nenhuma tentativa é escondida. */
  tentativas: TentativaNfeVisao[];
  eventos: EventoNfeVisao[];
  podeConciliar: boolean;
  /** Etapa 8: e-mail sugerido (cadastro do cliente) e envios já feitos. */
  emailCliente: string | null;
  envios: EnvioEmailVisao[];
}

export interface VendaElegivelNfe {
  id: string;
  numero: number | null;
  clienteNome: string | null;
  valorTotal: string;
  status: string;
  data: string;
  /** Última tentativa de NF-e da venda, se houver. */
  nfe: { status: StatusNfe; situacao: SituacaoNfe; tentativa: number } | null;
}

export type CategoriaOcorrencia = 'VENDA' | 'CLIENTE' | 'PRODUTO' | 'PAGAMENTO' | 'OPERACAO_FISCAL' | 'EMITENTE' | 'OUTROS';

export interface OcorrenciaVisao {
  codigo: string;
  mensagem: string;
  categoria: CategoriaOcorrencia;
  item: number | null;
}

export interface PreparacaoNfeVisao {
  venda: {
    id: string;
    numero: number | null;
    status: string;
    clienteNome: string | null;
    clienteDocumento: string | null;
    valorTotal: string | null;
    quantidadeItens: number;
  };
  formaPagamento: string | null;
  ambiente: string | null;
  naturezaOperacao: string | null;
  bloqueios: OcorrenciaVisao[];
  avisos: OcorrenciaVisao[];
  /** Identifica ESTA preparação; a emissão só aceita se a venda não mudou. */
  payloadHash: string | null;
  emissao: AcaoDisponivel;
  tentativas: TentativaNfeVisao[];
}

// ── Utilitários de apresentação segura ───────────────────────────────────────

// CPF/CNPJ só com as pontas: CNPJ vira 11.***.***/0001-81 e CPF vira ***.456.789-**.
export function mascaraDocumento(doc: string | null | undefined): string | null {
  const d = (doc ?? '').replace(/\D/g, '');
  if (d.length === 14) return `${d.slice(0, 2)}.***.***/${d.slice(8, 12)}-${d.slice(12)}`;
  if (d.length === 11) return `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**`;
  return d ? '***' : null;
}

export function mascaraInvoiceId(id: string | null): string | null {
  if (!id) return null;
  return id.length <= 12 ? `${id.slice(0, 4)}…` : `${id.slice(0, 8)}…${id.slice(-4)}`;
}

const PREFIXOS: Array<[RegExp, CategoriaOcorrencia]> = [
  [/^(VENDA_|ITENS_|TOTAL_|RATEIO_|FRETE_)/, 'VENDA'],
  [/^DEST_/, 'CLIENTE'],
  [/^ITEM_/, 'PRODUTO'],
  [/^PAGAMENTO_/, 'PAGAMENTO'],
  [/^(CONSUMIDOR_|PRESENCA_|INTERMEDIADOR_|OPERACAO_|ORIGEM_MERCADORIA|CST_PIS_COFINS_)/, 'OPERACAO_FISCAL'],
  [/^(EMITENTE_|AMBIENTE_|NATUREZA_)/, 'EMITENTE'],
];

/** Categoria de exibição, pelo prefixo do código que a preparação já devolve. */
export function categoriaOcorrencia(codigo: string): CategoriaOcorrencia {
  return PREFIXOS.find(([re]) => re.test(codigo))?.[1] ?? 'OUTROS';
}

const visaoOcorrencia = (o: Ocorrencia): OcorrenciaVisao =>
  ({ codigo: o.codigo, mensagem: o.mensagem, categoria: categoriaOcorrencia(o.codigo), item: o.item ?? null });

const INTEGRACAO_DESATIVADA = 'A integração com a Notaas ainda não está habilitada neste ambiente.';

// ── Ações disponíveis (as mesmas regras que as actions aplicam) ─────────────

interface ContextoAcoes {
  gatewayModo: GatewayNfe['modo'];
  podeConciliar: boolean;
  /** Autorização de emitir/reenviar; não afeta consultar nem conciliar. */
  emissaoAutorizada: boolean;
  /** Trava NFE_CANCELAMENTO_AUTORIZADO do Worker. */
  cancelamentoAutorizado?: boolean;
  /** Trava NFE_PRODUCAO_AUTORIZADA do Worker (conciliar/cancelar em produção; as Edges conferem a delas). */
  producaoAutorizada?: boolean;
  /** Trava NFE_EMAIL_AUTORIZADO do Worker. */
  emailAutorizado?: boolean;
  /** Produção liberada nos DOIS lados (Worker e Edges): reenviar em produção. */
  producaoLiberada?: boolean;
  /** Ambiente da configuração fiscal ativa: é o da tentativa que um reenvio criaria. */
  ambienteAtivo?: string | null;
  /** Relógio (testes). */
  agora?: number;
  /** Esta é a última tentativa da venda. */
  ultima: boolean;
  /** A venda tem alguma tentativa em estado ativo. */
  ativoNaVenda: boolean;
}

const ok: AcaoDisponivel = { permitido: true, motivo: null };
const nao = (motivo: string): AcaoDisponivel => ({ permitido: false, motivo });

export function acoesDoDocumento(doc: NfeDocumento, c: ContextoAcoes): AcoesDocumentoNfe {
  let consultarStatus = ok;
  if (doc.ambiente !== 'homologacao' && doc.ambiente !== 'producao') consultarStatus = nao('Documento com ambiente desconhecido.');
  else if (doc.invoiceId && c.gatewayModo === 'desativado') consultarStatus = nao(INTEGRACAO_DESATIVADA);

  let conciliar: AcaoDisponivel;
  const recusaConciliacao = motivoRecusaConciliacao(doc, c.producaoAutorizada === true);
  if (recusaConciliacao) conciliar = nao(recusaConciliacao);
  else if (!c.podeConciliar) conciliar = nao('Seu perfil não tem acesso à conciliação fiscal.');
  else conciliar = ok;

  let reenviar: AcaoDisponivel;
  const recusaReenvio = motivoRecusaReenvio(doc);
  if (!c.ultima) reenviar = nao('Já existe uma tentativa posterior para esta venda.');
  else if (recusaReenvio) reenviar = nao(recusaReenvio);
  else if (c.ativoNaVenda) reenviar = nao('Já existe NF-e ativa para esta venda.');
  else if (c.gatewayModo === 'desativado') reenviar = nao(INTEGRACAO_DESATIVADA);
  else if (!c.emissaoAutorizada) reenviar = nao(EMISSAO_DESABILITADA);
  else if (c.ambienteAtivo && recusaAmbiente(c.ambienteAtivo, c.producaoLiberada === true)) reenviar = nao(PRODUCAO_NAO_AUTORIZADA);
  else reenviar = ok;

  let arquivos: AcaoDisponivel;
  const recusaArquivos = motivoRecusaArquivos(doc);
  if (recusaArquivos) arquivos = nao(recusaArquivos);
  else if (c.gatewayModo === 'desativado') arquivos = nao(INTEGRACAO_DESATIVADA);
  else arquivos = ok;

  // Cancelar: mesmas regras da Edge, a trava do Worker e a tela fiscal (como conciliar).
  let cancelar: AcaoDisponivel;
  const recusaCancelar = recusaCancelamento(doc, c.agora ?? Date.now(), c.producaoAutorizada === true);
  if (recusaCancelar) cancelar = nao(recusaCancelar.mensagem);
  else if (c.gatewayModo === 'desativado') cancelar = nao(INTEGRACAO_DESATIVADA);
  else if (c.cancelamentoAutorizado !== true) cancelar = nao(CANCELAMENTO_DESABILITADO);
  else if (!c.podeConciliar) cancelar = nao('Seu perfil não tem acesso ao cancelamento fiscal.');
  else cancelar = ok;

  let xmlCancelamento: AcaoDisponivel;
  const recusaXmlCanc = motivoRecusaXmlCancelamento(doc);
  if (recusaXmlCanc) xmlCancelamento = nao(recusaXmlCanc);
  else if (c.gatewayModo === 'desativado') xmlCancelamento = nao(INTEGRACAO_DESATIVADA);
  else xmlCancelamento = ok;

  let enviarEmail: AcaoDisponivel;
  const planoEnvio = planoEmail(doc);
  if ('recusa' in planoEnvio) enviarEmail = nao(planoEnvio.recusa);
  else if (c.gatewayModo === 'desativado') enviarEmail = nao(INTEGRACAO_DESATIVADA);
  else if (c.emailAutorizado !== true) enviarEmail = nao(EMAIL_DESABILITADO);
  else enviarEmail = ok;

  return { consultarStatus, conciliar, reenviar, arquivos, cancelar, xmlCancelamento, enviarEmail };
}

function visaoTentativa(doc: NfeDocumento, acoes: AcoesDocumentoNfe): TentativaNfeVisao {
  return {
    id: doc.id,
    tentativa: doc.tentativa,
    status: doc.status as StatusNfe,
    ambiente: doc.ambiente,
    situacao: situacaoDocumento(doc),
    envioProcessando: doc.envioProcessandoEm !== null,
    envioIncerto: doc.envioIncerto,
    invoiceIdMascarado: mascaraInvoiceId(doc.invoiceId),
    numero: doc.numero,
    serie: doc.serie,
    chaveAcesso: doc.chaveAcesso,
    protocolo: doc.protocolo,
    codigoStatus: doc.codigoStatus,
    motivo: doc.motivo,
    tpAmb: doc.tpAmb === 1 || doc.tpAmb === 2 ? doc.tpAmb : null,
    valorTotal: doc.valorTotal,
    emitidaEm: doc.emitidaEm?.toISOString() ?? null,
    criadoEm: doc.createdAt.toISOString(),
    atualizadoEm: doc.updatedAt.toISOString(),
    statusConsultadoEm: doc.statusConsultadoEm?.toISOString() ?? null,
    prazoCancelamentoAte: doc.status === 'issued' ? prazoCancelamento(doc.emitidaEm)?.toISOString() ?? null : null,
    cancelamentoSolicitadoEm: doc.status === 'issued' ? doc.cancelamentoSolicitadoEm?.toISOString() ?? null : null,
    canceladaEm: doc.canceladaEm?.toISOString() ?? null,
    acoes,
  };
}

const ATIVOS = STATUS_NFE_ATIVOS as readonly string[];

/** Tentativas de uma venda (mais recente primeiro) com as ações de cada uma. */
function visaoTentativas(docs: NfeDocumento[], op: OpcoesPainel): TentativaNfeVisao[] {
  const ordenadas = [...docs].sort((a, b) => b.tentativa - a.tentativa);
  const ativoNaVenda = ordenadas.some((d) => ATIVOS.includes(d.status));
  return ordenadas.map((d, i) => visaoTentativa(d, acoesDoDocumento(d, { ...op, ultima: i === 0, ativoNaVenda })));
}

// ── Consultas ────────────────────────────────────────────────────────────────

export interface OpcoesPainel {
  gatewayModo: GatewayNfe['modo'];
  podeConciliar: boolean;
  emissaoAutorizada: boolean;
  cancelamentoAutorizado?: boolean;
  /** Trava NFE_PRODUCAO_AUTORIZADA do Worker. */
  producaoAutorizada?: boolean;
  /** Produção liberada nos dois lados (Worker e Edges). */
  producaoLiberada?: boolean;
  /** Ambiente da configuração fiscal ativa. */
  ambienteAtivo?: string | null;
  /** Trava NFE_EMAIL_AUTORIZADO do Worker. */
  emailAutorizado?: boolean;
}

/** Limite de documentos carregados de uma vez (a tabela filtra no navegador). */
export const LIMITE_DOCUMENTOS_PAINEL = 1000;

async function configuracaoAtiva(db: BancoNfe): Promise<ConfiguracaoFiscalVisao | null> {
  const [cfg] = await db
    .select({ ambiente: fiscalConfiguracoes.ambiente, validada: fiscalConfiguracoes.configuracaoValidada, validadaEm: fiscalConfiguracoes.validadaEm })
    .from(fiscalConfiguracoes)
    .where(eq(fiscalConfiguracoes.ativo, true))
    .limit(1);
  return cfg ? { ambiente: cfg.ambiente, validada: cfg.validada, validadaEm: cfg.validadaEm?.toISOString() ?? null } : null;
}

export async function listarPainelNfe(db: BancoNfe, op: OpcoesPainel): Promise<PainelNfe> {
  const docs = await db
    .select()
    .from(nfeDocumentos)
    .orderBy(desc(nfeDocumentos.updatedAt))
    .limit(LIMITE_DOCUMENTOS_PAINEL + 1);
  const truncado = docs.length > LIMITE_DOCUMENTOS_PAINEL;
  const carregados = docs.slice(0, LIMITE_DOCUMENTOS_PAINEL);

  const porVenda = new Map<string, NfeDocumento[]>();
  for (const d of carregados) porVenda.set(d.origemId, [...(porVenda.get(d.origemId) ?? []), d]);

  const vendaIds = [...porVenda.keys()];
  const vendasInfo = vendaIds.length
    ? await db.select({ id: vendas.id, numero: vendas.numero, clienteNome: vendas.clienteNome }).from(vendas).where(inArray(vendas.id, vendaIds))
    : [];
  const infoVenda = new Map(vendasInfo.map((v) => [v.id, v]));

  const linhas: LinhaPainelNfe[] = [];
  for (const [vendaId, lista] of porVenda) {
    const tentativas = visaoTentativas(lista, op);
    const maisRecente = [...lista].sort((a, b) => b.tentativa - a.tentativa)[0];
    const v = infoVenda.get(vendaId);
    linhas.push({
      vendaId,
      vendaNumero: v?.numero ?? null,
      clienteNome: maisRecente.destinatarioNome ?? v?.clienteNome ?? null,
      clienteDocumento: mascaraDocumento(maisRecente.destinatarioDocumento),
      quantidadeTentativas: lista.length,
      atual: tentativas[0],
    });
  }
  linhas.sort((a, b) => b.atual.atualizadoEm.localeCompare(a.atual.atualizadoEm));

  const conta = (...s: SituacaoNfe[]) => linhas.filter((l) => s.includes(l.atual.situacao)).length;
  return {
    linhas,
    indicadores: {
      total: linhas.length,
      autorizadas: conta('AUTORIZADA'),
      emProcessamento: conta('AGUARDANDO_ENVIO', 'EM_PROCESSAMENTO_OU_CONCILIACAO', 'NA_FILA_NOTAAS', 'PROCESSANDO_SEFAZ'),
      comErro: conta('ERRO_CONFIRMADO'),
      conciliacaoNecessaria: conta('CONCILIACAO_NECESSARIA'),
      canceladas: conta('CANCELADA', 'INUTILIZADA'),
    },
    configuracao: await configuracaoAtiva(db),
    emissaoHabilitada: op.gatewayModo !== 'desativado' && op.emissaoAutorizada,
    podeConciliar: op.podeConciliar,
    truncado,
  };
}

export async function detalharNfeVenda(db: BancoNfe, vendaId: string, op: OpcoesPainel): Promise<DetalheNfeVenda | null> {
  const [venda] = await db
    .select({ id: vendas.id, numero: vendas.numero, clienteNome: vendas.clienteNome, status: vendas.status, valorTotal: vendas.valorTotal })
    .from(vendas)
    .where(eq(vendas.id, vendaId));
  if (!venda) return null;
  const docs = await db
    .select()
    .from(nfeDocumentos)
    .where(and(eq(nfeDocumentos.origemTipo, 'venda'), eq(nfeDocumentos.origemId, vendaId)));
  const tentativas = visaoTentativas(docs, op);
  const porId = new Map(docs.map((d) => [d.id, d.tentativa]));
  const ids = docs.map((d) => d.id);

  const auditoria = ids.length
    ? await db
      .select({ criadoEm: auditLogs.createdAt, tabela: auditLogs.tabela, registroId: auditLogs.registroId, dados: auditLogs.dadosNovos, autor: auditLogs.userName })
      .from(auditLogs)
      .where(sql`(${auditLogs.tabela} = 'nfe_documentos' and ${auditLogs.registroId} in ${ids})
              or (${auditLogs.tabela} = 'fiscal_configuracoes' and ${auditLogs.dadosNovos}->>'nfe_documento_id' in ${ids})`)
      .orderBy(auditLogs.createdAt)
    : [];

  // Só metadados de uma lista fechada de campos; nunca o registro inteiro.
  const eventos: EventoNfeVisao[] = [];
  for (const a of auditoria) {
    const d = (a.dados ?? {}) as Record<string, unknown>;
    if (typeof d.evento !== 'string' || !EVENTOS_VISIVEIS.has(d.evento)) continue;
    const docId = a.tabela === 'nfe_documentos' ? a.registroId : (d.nfe_documento_id as string | undefined);
    eventos.push({
      data: a.criadoEm.toISOString(),
      evento: d.evento as EventoNfe,
      tentativa: docId ? porId.get(docId) ?? null : null,
      status: typeof d.status === 'string' ? d.status : null,
      origem: typeof d.origem === 'string' ? d.origem : null,
      autor: a.autor,
    });
  }

  const recente = [...docs].sort((a, b) => b.tentativa - a.tentativa)[0];
  const envios = await listarEnviosEmail(db, ids);
  return {
    venda: {
      id: venda.id,
      numero: venda.numero,
      clienteNome: recente?.destinatarioNome ?? venda.clienteNome,
      clienteDocumento: mascaraDocumento(recente?.destinatarioDocumento),
      status: venda.status,
      valorTotal: venda.valorTotal,
    },
    tentativas,
    eventos,
    podeConciliar: op.podeConciliar,
    emailCliente: recente ? await emailSugerido(db, recente) : null,
    envios,
  };
}

/** Vendas que a preparação aceita (mesmo tipo/status que ela exige), mais recentes primeiro. */
export async function listarVendasElegiveisNfe(db: BancoNfe, limite = 200): Promise<VendaElegivelNfe[]> {
  const lista = await db
    .select({
      id: vendas.id, numero: vendas.numero, clienteNome: vendas.clienteNome, valorTotal: vendas.valorTotal,
      status: vendas.status, dataAprovacao: vendas.dataAprovacao, dataEmissao: vendas.dataEmissao,
    })
    .from(vendas)
    .where(and(
      eq(vendas.ativo, true),
      inArray(vendas.tipo, [...TIPO_VENDA_EMITIVEL] as (typeof vendas.tipo.enumValues)[number][]),
      inArray(vendas.status, [...STATUS_VENDA_EMITIVEL] as (typeof vendas.status.enumValues)[number][]),
    ))
    .orderBy(desc(sql`coalesce(${vendas.dataAprovacao}, ${vendas.dataEmissao})`))
    .limit(limite);
  const ids = lista.map((v) => v.id);
  const docs = ids.length
    ? await db.select().from(nfeDocumentos).where(and(eq(nfeDocumentos.origemTipo, 'venda'), inArray(nfeDocumentos.origemId, ids)))
    : [];
  const ultima = new Map<string, NfeDocumento>();
  for (const d of docs) if ((ultima.get(d.origemId)?.tentativa ?? 0) < d.tentativa) ultima.set(d.origemId, d);
  return lista.map((v) => {
    const d = ultima.get(v.id);
    return {
      id: v.id,
      numero: v.numero,
      clienteNome: v.clienteNome,
      valorTotal: v.valorTotal,
      status: v.status,
      data: (v.dataAprovacao ?? v.dataEmissao).toISOString(),
      nfe: d ? { status: d.status as StatusNfe, situacao: situacaoDocumento(d), tentativa: d.tentativa } : null,
    };
  });
}

/**
 * Visão da preparação para a tela: resumo, pendências por categoria e se a
 * emissão está disponível — sem payload nem snapshot.
 */
export async function visaoPreparacao(
  db: BancoNfe,
  prep: ResultadoPreparacaoNfe,
  op: OpcoesPainel,
): Promise<PreparacaoNfeVisao> {
  const s = prep.snapshot;
  const docs = prep.documentos.length
    ? await db.select().from(nfeDocumentos).where(inArray(nfeDocumentos.id, prep.documentos.map((d) => d.id)))
    : [];
  const tentativas = visaoTentativas(docs, op);

  // Mesmas recusas de emitirNfeHomologacaoServico, na mesma ordem de prioridade.
  let emissao: AcaoDisponivel = ok;
  const ativo = docs.find((d) => ATIVOS.includes(d.status));
  if (prep.bloqueios.length > 0 || !prep.payloadHash) emissao = nao('Existem pendências fiscais que precisam ser corrigidas antes da emissão.');
  else if (ativo) emissao = nao('Esta venda já tem NF-e em andamento ou autorizada.');
  else if (tentativas.length > 0) {
    emissao = nao(tentativas[0].status === 'error'
      ? 'A última tentativa desta venda terminou em erro. Use "Reenviar NF-e" no detalhe da nota.'
      : `Esta venda já tem NF-e em ${tentativas[0].status}; não é possível emitir outra.`);
  } else if (op.gatewayModo === 'desativado') emissao = nao(INTEGRACAO_DESATIVADA);
  else if (!op.emissaoAutorizada) emissao = nao(EMISSAO_DESABILITADA);
  else if (s.emitente && recusaAmbiente(s.emitente.ambiente, op.producaoLiberada === true)) emissao = nao(PRODUCAO_NAO_AUTORIZADA);

  return {
    venda: {
      id: prep.venda.id,
      numero: prep.venda.numero,
      status: prep.venda.status,
      clienteNome: prep.venda.clienteNome,
      clienteDocumento: mascaraDocumento(s.destinatario?.documento),
      valorTotal: prep.venda.valorTotal,
      quantidadeItens: prep.venda.quantidadeItens,
    },
    formaPagamento: s.pagamento?.nome ?? null,
    ambiente: s.emitente?.ambiente ?? null,
    naturezaOperacao: s.emitente?.naturezaOperacao ?? null,
    bloqueios: prep.bloqueios.map(visaoOcorrencia),
    avisos: prep.avisos.map(visaoOcorrencia),
    payloadHash: prep.payloadHash,
    emissao,
    tentativas,
  };
}
