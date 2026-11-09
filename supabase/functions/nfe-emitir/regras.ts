// Condições para a Edge `nfe-emitir` chamar a Notaas. Puras (sem Deno, sem
// banco): o Vitest cobre cada caso.
//
// Dois tipos de recusa:
//   ignorar   o documento não está em condição de envio POR ESTE pedido (já
//             enviado, em processamento, incerto, não reivindicado...). Nada
//             é gravado: outro fluxo é dono dele.
//   falhar    é certo que NADA foi enviado e o documento não pode seguir
//             (config inativa, ambiente, payload/hash ausentes ou divergentes).
//             O documento vai para `error`, liberando o reenvio explícito.

import { ehAmbienteNfe, EMISSAO_BLOQUEADA_DIVERGENCIA, recusaAmbiente, rotuloAmbiente } from '../_shared/ambiente-nfe.ts';

export interface DocumentoParaEnvio {
  id: string;
  origem_tipo: string;
  ambiente: string;
  status: string;
  payload_envio: unknown;
  payload_hash: string | null;
  envio_iniciado_em: Date | string | null;
  envio_processando_em: Date | string | null;
  envio_incerto: boolean;
  invoice_id: string | null;
}

export interface ConfiguracaoFiscalAtiva {
  ambiente: string;
}

export type Veredito =
  | { acao: 'enviar' }
  | { acao: 'ignorar'; motivo: 'ja_processado' | 'nao_reivindicado' | 'em_processamento' | 'envio_incerto'; mensagem: string }
  | { acao: 'falhar'; codigo: string; mensagem: string };

const HASH = /^[0-9a-f]{64}$/;

/** Primeira barreira: estado do documento. Nada aqui grava. */
export function vereditoEstado(doc: DocumentoParaEnvio): Veredito | null {
  if (doc.invoice_id !== null) {
    return { acao: 'ignorar', motivo: 'ja_processado', mensagem: 'Documento já tem invoiceId; não é reenviado.' };
  }
  if (doc.status !== 'submitting') {
    // issued, cancelled, inutilized, error, queued, processing
    return { acao: 'ignorar', motivo: 'ja_processado', mensagem: `Documento em "${doc.status}" não é enviado.` };
  }
  if (doc.envio_iniciado_em === null) {
    return { acao: 'ignorar', motivo: 'nao_reivindicado', mensagem: 'Envio não foi reivindicado pelo servidor.' };
  }
  if (doc.envio_processando_em !== null) {
    // Em andamento, ou abandonado por uma execução que caiu: nos dois casos
    // não se sabe se a Notaas recebeu. Não expira; só conciliação libera.
    return { acao: 'ignorar', motivo: 'em_processamento', mensagem: 'Envio em processamento por outra execução; não é repetido.' };
  }
  if (doc.envio_incerto) {
    return { acao: 'ignorar', motivo: 'envio_incerto', mensagem: 'Envio sem confirmação da Notaas; não é repetido.' };
  }
  return null;
}

export interface CondicoesAmbiente {
  /** NFE_PRODUCAO_AUTORIZADA === "true" nas Edge Functions. */
  producaoLiberada: boolean;
  /** Algum documento tem tpAmb informado diferente do seu ambiente. */
  divergenciaPendente: boolean;
}

/** Segunda barreira: conteúdo e configuração. Recusa aqui = certeza de não envio. */
export function vereditoConteudo(
  doc: DocumentoParaEnvio,
  config: ConfiguracaoFiscalAtiva | null,
  hashRecalculado: string | null,
  apiKeyConfigurada: boolean,
  amb: CondicoesAmbiente = { producaoLiberada: false, divergenciaPendente: false },
): Veredito {
  if (doc.origem_tipo !== 'venda') return { acao: 'falhar', codigo: 'EDGE_ORIGEM_INVALIDA', mensagem: 'Origem do documento inválida.' };
  if (!ehAmbienteNfe(doc.ambiente)) return { acao: 'falhar', codigo: 'EDGE_AMBIENTE', mensagem: 'Documento com ambiente desconhecido.' };
  if (!config) return { acao: 'falhar', codigo: 'EDGE_CONFIG_INATIVA', mensagem: 'Não há configuração fiscal ativa.' };
  if (config.ambiente !== doc.ambiente) {
    return {
      acao: 'falhar',
      codigo: 'EDGE_AMBIENTE',
      mensagem: `Documento de ${rotuloAmbiente(doc.ambiente)}, mas a configuração fiscal ativa é de ${rotuloAmbiente(config.ambiente)}; nada foi enviado.`,
    };
  }
  const recusa = recusaAmbiente(doc.ambiente, amb.producaoLiberada);
  if (recusa) return { acao: 'falhar', codigo: 'EDGE_PRODUCAO_NAO_AUTORIZADA', mensagem: recusa };
  if (amb.divergenciaPendente) return { acao: 'falhar', codigo: 'EDGE_AMBIENTE_DIVERGENTE', mensagem: EMISSAO_BLOQUEADA_DIVERGENCIA };
  if (doc.payload_envio === null || typeof doc.payload_envio !== 'object' || Array.isArray(doc.payload_envio)) {
    return { acao: 'falhar', codigo: 'EDGE_PAYLOAD_AUSENTE', mensagem: 'Documento sem payload de envio.' };
  }
  if (!doc.payload_hash || !HASH.test(doc.payload_hash)) {
    return { acao: 'falhar', codigo: 'EDGE_HASH_AUSENTE', mensagem: 'Documento sem hash do payload.' };
  }
  if (hashRecalculado !== doc.payload_hash) {
    return { acao: 'falhar', codigo: 'EDGE_HASH_DIVERGENTE', mensagem: 'Hash do payload gravado não confere; nada foi enviado.' };
  }
  if (!apiKeyConfigurada) return { acao: 'falhar', codigo: 'EDGE_NOTAAS_NAO_CONFIGURADA', mensagem: 'Integração com a Notaas não configurada no servidor.' };
  return { acao: 'enviar' };
}

/**
 * Segunda trava da emissão (E6A), independente da flag do Next: a Edge só
 * fala com a Notaas com NFE_EMISSAO_HABILITADA exatamente "true" no ambiente
 * das Edge Functions. Ausente, vazio ou qualquer outro valor ("false", "sim",
 * "1", "TRUE", " true") = desabilitada. Sem fallback.
 */
export function emissaoHabilitada(valor: string | null | undefined): boolean {
  return valor === 'true';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Corpo aceito: exatamente { documentoId: UUID }. Qualquer outro campo é recusado. */
export function leCorpo(corpo: unknown): string | null {
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) return null;
  const chaves = Object.keys(corpo);
  if (chaves.length !== 1 || chaves[0] !== 'documentoId') return null;
  const id = (corpo as { documentoId: unknown }).documentoId;
  return typeof id === 'string' && UUID.test(id) ? id.toLowerCase() : null;
}
