// Regra ÚNICA de como um informe da Notaas (consulta de status, webhook ou
// conciliação) muda um documento de NF-e. Pura, sem dependências externas e
// sem Deno: roda nas Edge Functions (nfe-status, nfe-webhook, nfe-conciliar)
// e no Next (lib/fiscal), que aplicam o mesmo plano cada um com seu driver.
//
// Princípios:
//   - status só anda para a frente (PARA_FRENTE). Informe antigo, repetido ou
//     fora de ordem vira "ignorar" e não escreve nada;
//   - dados da autorização (chave, protocolo, número, série, data) são
//     gravados uma vez. Informe posterior com valor diferente não sobrescreve:
//     vira divergência para análise;
//   - nada aqui autoriza envio. Este módulo nunca decide reemitir.

import { ambienteDiverge, ehAmbienteNfe, tpAmbEsperado } from './ambiente-nfe.ts';

export const STATUS_NFE = ['submitting', 'queued', 'processing', 'issued', 'error', 'cancelled', 'inutilized'] as const;
export type StatusNfe = (typeof STATUS_NFE)[number];
export type StatusExterno = Exclude<StatusNfe, 'submitting'>;
export const STATUS_EXTERNOS: readonly StatusExterno[] = ['queued', 'processing', 'issued', 'error', 'cancelled', 'inutilized'];

const PARA_FRENTE: Record<StatusNfe, readonly StatusNfe[]> = {
  submitting: ['queued', 'processing', 'issued', 'error', 'cancelled', 'inutilized'],
  queued: ['processing', 'issued', 'error', 'inutilized'],
  processing: ['issued', 'error', 'inutilized'],
  // A Notaas reprocessa sozinha (retryCount): uma nota em error pode acabar
  // autorizada. Voltar a queued/processing não é registrado.
  error: ['issued'],
  // Único destino de uma nota autorizada.
  issued: ['cancelled'],
  cancelled: [],
  inutilized: [],
};

export type DecisaoTransicao = 'igual' | 'aplicar' | 'ignorar';

export function decideTransicao(atual: StatusNfe, novo: StatusNfe): DecisaoTransicao {
  if (atual === novo) return 'igual';
  return (PARA_FRENTE[atual] ?? []).includes(novo) ? 'aplicar' : 'ignorar';
}

// ── Situação derivada (sem coluna nova no banco) ─────────────────────────────

/**
 * Tempo depois do qual uma execução da Edge com certeza não está mais viva
 * (o limite de parede da plataforma é bem menor). Serve SÓ para dizer "não há
 * mais nada em andamento, cabe conciliar" — nunca autoriza reenvio.
 */
export const LIMITE_EXECUCAO_EDGE_MS = 15 * 60_000;

export type SituacaoNfe =
  | 'AGUARDANDO_ENVIO'
  | 'EM_PROCESSAMENTO_OU_CONCILIACAO'
  | 'CONCILIACAO_NECESSARIA'
  | 'NA_FILA_NOTAAS'
  | 'PROCESSANDO_SEFAZ'
  | 'AUTORIZADA'
  | 'ERRO_CONFIRMADO'
  | 'CANCELADA'
  | 'INUTILIZADA';

export interface EstadoEnvio {
  status: string;
  invoiceId: string | null;
  envioIniciadoEm: Date | string | null;
  envioProcessandoEm: Date | string | null;
  envioIncerto: boolean;
}

const ms = (v: Date | string | null) => (v === null ? null : new Date(v).getTime());

export function situacaoDocumento(doc: EstadoEnvio, agora = Date.now()): SituacaoNfe {
  switch (doc.status) {
    case 'queued': return 'NA_FILA_NOTAAS';
    case 'processing': return 'PROCESSANDO_SEFAZ';
    case 'issued': return 'AUTORIZADA';
    case 'error': return 'ERRO_CONFIRMADO';
    case 'cancelled': return 'CANCELADA';
    case 'inutilized': return 'INUTILIZADA';
  }
  // submitting
  if (doc.invoiceId !== null) return 'NA_FILA_NOTAAS';
  if (doc.envioIncerto) return 'CONCILIACAO_NECESSARIA';
  const desde = ms(doc.envioProcessandoEm) ?? ms(doc.envioIniciadoEm);
  if (desde === null) return 'AGUARDANDO_ENVIO';
  return agora - desde >= LIMITE_EXECUCAO_EDGE_MS ? 'CONCILIACAO_NECESSARIA' : 'EM_PROCESSAMENTO_OU_CONCILIACAO';
}

// ── Informe externo e plano de atualização ───────────────────────────────────

export interface InformeNotaas {
  origem: 'status' | 'webhook' | 'conciliacao';
  status: StatusExterno;
  tpAmb: 1 | 2 | null;
  numero?: number | null;
  serie?: number | null;
  chaveAcesso?: string | null;
  protocolo?: string | null;
  codigoStatus?: number | null;
  motivo?: string | null;
  /** dataRecebimento/dhRecbto da SEFAZ (ISO 8601). */
  dataAutorizacao?: string | null;
  valorTotal?: number | null;
  valorProdutos?: number | null;
  valorTributos?: number | null;
  mensagemErro?: string | null;
}

export interface DocumentoParaInforme {
  status: string;
  ambiente: string;
  envioIncerto: boolean;
  envioProcessandoEm: Date | string | null;
  numero: number | null;
  serie: number | null;
  chaveAcesso: string | null;
  protocolo: string | null;
  codigoStatus: number | null;
  motivo: string | null;
  emitidaEm: Date | string | null;
  valorTotal: string | null;
  valorProdutos: string | null;
  valorTributos: string | null;
  /** tp_amb gravado no documento (1, 2 ou null = ainda não informado). */
  tpAmb: number | null;
  /** tpAmb conhecido de antes (202 da emissão), quando o informe não traz. */
  tpAmbConhecido: 1 | 2 | null;
}

/** Colunas que o plano pode escrever (nomes do schema Drizzle). */
export interface MudancaDocumento {
  status?: StatusExterno;
  numero?: number;
  serie?: number;
  chaveAcesso?: string;
  protocolo?: string;
  codigoStatus?: number;
  motivo?: string;
  /** 1 = produção, 2 = homologação; só quando a Notaas informa. */
  tpAmb?: 1 | 2;
  /** ISO 8601 */
  emitidaEm?: string;
  valorTotal?: string;
  valorProdutos?: string;
  valorTributos?: string;
  erroDetalhes?: Record<string, unknown>;
  envioIncerto?: false;
  /** true = liberar envio_processando_em (a nota já tem resultado). */
  liberaProcessamento?: true;
}

export interface PlanoInforme {
  decisao: DecisaoTransicao | 'recusar';
  statusFinal: StatusNfe;
  mudanca: MudancaDocumento;
  /** Evento de auditoria quando algo mudou de fato; null = nada a auditar. */
  evento: 'NFE_STATUS_ATUALIZADO' | 'NFE_ERRO' | 'NFE_DADOS_FISCAIS_COMPLEMENTADOS' | null;
  /** Campos em que o informe difere do que já está gravado (não sobrescritos). */
  divergencias: string[];
  avisos: { codigo: string; mensagem: string }[];
  alertaAmbiente: boolean;
  /** Autorização comprovada no ambiente do documento: pode marcar configuracao_validada. */
  autorizacaoConfirmada: boolean;
}

const CSTAT_AUTORIZADA = new Set([100, 150]);

/** Remove chave da Notaas e caracteres de controle; corta. */
export function limpaExterno(v: unknown, max = 500): string | null {
  if (typeof v !== 'string') return null;
  const t = v.replace(/ntaas_[A-Za-z0-9_-]+/g, 'ntaas_[redacted]').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  return t ? t.slice(0, max) : null;
}

export function inteiroEntre(v: unknown, min: number, max: number): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null;
}

export function chaveValida(v: unknown): string | null {
  return typeof v === 'string' && /^\d{44}$/.test(v) ? v : null;
}

export function protocoloValido(v: unknown): string | null {
  return typeof v === 'string' && /^[0-9]{1,30}$/.test(v.trim()) ? v.trim() : null;
}

export function dataIsoValida(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 40) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** Reais (number) → decimal com 2 casas, como o numeric(14,2) do banco. */
export function decimal2(v: unknown): string | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) >= 1e12) return null;
  return (Math.round(v * 100) / 100).toFixed(2);
}

const mesmoInstante = (a: Date | string | null, b: string) => a !== null && new Date(a).getTime() === new Date(b).getTime();

/**
 * Decide o que o informe muda no documento. Não lê nem escreve banco: quem
 * chama trava a linha (FOR UPDATE), aplica `mudanca` e grava a auditoria na
 * mesma transação.
 */
export function planejaInforme(doc: DocumentoParaInforme, inf: InformeNotaas): PlanoInforme {
  const atual = doc.status as StatusNfe;
  const plano: PlanoInforme = {
    decisao: 'ignorar', statusFinal: atual, mudanca: {}, evento: null,
    divergencias: [], avisos: [], alertaAmbiente: false, autorizacaoConfirmada: false,
  };

  if (!ehAmbienteNfe(doc.ambiente)) {
    plano.decisao = 'recusar';
    plano.avisos.push({ codigo: 'AMBIENTE_INCOMPATIVEL', mensagem: 'Documento com ambiente desconhecido; informe não aplicado.' });
    return plano;
  }

  // tpAmb nulo é "não informado", nunca alerta. Divergência (tpAmb diferente
  // do ambiente do documento) é alerta: a nota existe e o estado real é
  // registrado, mas as emissões novas ficam bloqueadas (ambiente-nfe.ts).
  const tpAmbGravado = doc.tpAmb === 1 || doc.tpAmb === 2 ? doc.tpAmb : null;
  const tpAmb = inf.tpAmb ?? tpAmbGravado ?? doc.tpAmbConhecido;
  if (ambienteDiverge(doc.ambiente, inf.tpAmb)) {
    plano.alertaAmbiente = true;
    plano.avisos.push(inf.tpAmb === 1
      ? { codigo: 'ALERTA_AMBIENTE_PRODUCAO', mensagem: 'A Notaas informou tpAmb = 1 (produção) para um documento de homologação.' }
      : { codigo: 'ALERTA_AMBIENTE_HOMOLOGACAO', mensagem: 'A Notaas informou tpAmb = 2 (homologação) para um documento de produção.' });
  }

  const decisao = decideTransicao(atual, inf.status);
  plano.decisao = decisao;
  if (decisao === 'ignorar') {
    plano.avisos.push({ codigo: 'REGRESSAO_IGNORADA', mensagem: `Status externo "${inf.status}" ignorado: o documento já está em "${atual}" e o estado não volta.` });
    return plano;
  }

  const efetivo: StatusNfe = decisao === 'aplicar' ? inf.status : atual;
  plano.statusFinal = efetivo;
  const m = plano.mudanca;
  if (decisao === 'aplicar') m.status = inf.status;

  // Com resultado da Notaas, a tentativa deixou de estar "em envio" ou
  // "incerta" (o trigger só aceita isso junto com invoiceId/saída de submitting).
  if (efetivo !== 'submitting') {
    if (doc.envioIncerto) m.envioIncerto = false;
    if (doc.envioProcessandoEm !== null) m.liberaProcessamento = true;
  }

  let complementou = false;
  const umaVez = <K extends 'numero' | 'serie' | 'chaveAcesso' | 'protocolo' | 'tpAmb'>(campo: K, valor: MudancaDocumento[K] | null | undefined) => {
    if (valor === null || valor === undefined) return;
    const gravado = campo === 'tpAmb' ? tpAmbGravado : doc[campo];
    if (gravado === null) {
      (m as Record<string, unknown>)[campo] = valor;
      complementou = true;
    } else if (gravado !== valor) {
      plano.divergencias.push(campo);
    }
  };

  // Ambiente vale para qualquer status: guarda o primeiro tpAmb informado.
  umaVez('tpAmb', inf.tpAmb);

  if (efetivo === 'issued' || efetivo === 'cancelled') {
    umaVez('chaveAcesso', chaveValida(inf.chaveAcesso));
    umaVez('numero', inteiroEntre(inf.numero, 1, 999_999_999));
    umaVez('serie', inteiroEntre(inf.serie, 0, 999));
    // No cancelamento, o protocolo informado pela Notaas é o do evento de
    // cancelamento, não o da autorização: não vai para `protocolo`.
    if (efetivo === 'issued') umaVez('protocolo', protocoloValido(inf.protocolo));

    const cStat = inteiroEntre(inf.codigoStatus, 1, 999);
    const motivo = limpaExterno(inf.motivo);
    if (decisao === 'aplicar' && efetivo === 'issued') {
      // Quem autoriza descreve a situação atual na SEFAZ (substitui um 225 de antes).
      if (cStat !== null && cStat !== doc.codigoStatus) m.codigoStatus = cStat;
      if (motivo !== null && motivo !== doc.motivo) m.motivo = motivo;
    } else {
      if (cStat !== null && doc.codigoStatus === null) { m.codigoStatus = cStat; complementou = true; }
      if (motivo !== null && doc.motivo === null) { m.motivo = motivo; complementou = true; }
    }

    const data = dataIsoValida(inf.dataAutorizacao);
    if (efetivo === 'issued' && data) {
      if (doc.emitidaEm === null) { m.emitidaEm = data; complementou = true; }
      else if (!mesmoInstante(doc.emitidaEm, data)) plano.divergencias.push('emitidaEm');
    }
    for (const [campo, valor] of [['valorTotal', inf.valorTotal], ['valorProdutos', inf.valorProdutos], ['valorTributos', inf.valorTributos]] as const) {
      const d = decimal2(valor);
      if (d !== null && doc[campo] === null) { m[campo] = d; complementou = true; }
    }
  }

  if (efetivo === 'error' && decisao === 'aplicar') {
    const cStat = inteiroEntre(inf.codigoStatus, 1, 999);
    const motivo = limpaExterno(inf.motivo);
    if (cStat !== null) m.codigoStatus = cStat;
    if (motivo !== null) m.motivo = motivo;
    m.erroDetalhes = { origem: inf.origem, codigoStatus: cStat, motivo, mensagem: limpaExterno(inf.mensagemErro) };
  }

  if (plano.divergencias.length > 0) {
    plano.avisos.push({ codigo: 'DADOS_DIVERGENTES', mensagem: `A Notaas informou valores diferentes dos já gravados (${plano.divergencias.join(', ')}); nada foi sobrescrito.` });
  }

  if (decisao === 'aplicar') plano.evento = efetivo === 'error' ? 'NFE_ERRO' : 'NFE_STATUS_ATUALIZADO';
  else if (complementou) plano.evento = 'NFE_DADOS_FISCAIS_COMPLEMENTADOS';

  const cStatFinal = m.codigoStatus ?? doc.codigoStatus;
  const chaveFinal = m.chaveAcesso ?? doc.chaveAcesso;
  plano.autorizacaoConfirmada = efetivo === 'issued' && tpAmb !== null && tpAmb === tpAmbEsperado(doc.ambiente) && cStatFinal !== null && CSTAT_AUTORIZADA.has(cStatFinal) && chaveFinal !== null;
  return plano;
}
