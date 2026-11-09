// Regra ÚNICA de ambiente da NF-e (Etapa 9): homologação e produção. Pura,
// sem imports e sem Deno: roda nas Edge Functions e no Next (lib/fiscal).
//
//   - homologação: liberada como sempre (sem valor fiscal);
//   - produção: só com a trava NFE_PRODUCAO_AUTORIZADA = "true", conferida
//     dos DOIS lados (Worker e Edge Functions), além das travas de emissão e
//     de cancelamento que já existem;
//   - o ambiente da nota é o da configuração fiscal ativa no momento em que o
//     documento nasce, e nunca muda (trigger da 0012);
//   - tpAmb informado pela Notaas diferente do ambiente do documento é
//     DIVERGÊNCIA: a nota existe e o estado real é registrado, mas novas
//     emissões ficam bloqueadas até análise (ver existeDivergencia*).

export type AmbienteNfe = 'homologacao' | 'producao';

export const AMBIENTES_NFE: readonly AmbienteNfe[] = ['homologacao', 'producao'];

export function ehAmbienteNfe(v: unknown): v is AmbienteNfe {
  return v === 'homologacao' || v === 'producao';
}

/** tpAmb da SEFAZ esperado para o ambiente: 1 = produção, 2 = homologação. */
export function tpAmbEsperado(ambiente: string): 1 | 2 | null {
  return ambiente === 'producao' ? 1 : ambiente === 'homologacao' ? 2 : null;
}

/** Trava de produção: só o literal "true" libera. Ausente ou outro valor = bloqueada. */
export function producaoAutorizada(valor: string | null | undefined): boolean {
  return valor === 'true';
}

export const PRODUCAO_NAO_AUTORIZADA = 'Emissão em PRODUÇÃO não autorizada neste ambiente (trava NFE_PRODUCAO_AUTORIZADA).';

/**
 * Pode AGIR (emitir, reenviar, conciliar, cancelar) sobre um documento deste
 * ambiente? null = pode; senão, o motivo. Ler (status, webhook, XML, DANFE)
 * não depende disto: a nota existe, e o estado real dela é sempre registrado.
 */
export function recusaAmbiente(ambiente: string, producaoLiberada: boolean): string | null {
  if (ambiente === 'homologacao') return null;
  if (ambiente === 'producao') return producaoLiberada ? null : PRODUCAO_NAO_AUTORIZADA;
  return 'Ambiente fiscal desconhecido.';
}

/** tpAmb informado (não nulo) diferente do ambiente do documento. */
export function ambienteDiverge(ambiente: string, tpAmb: number | null | undefined): boolean {
  if (tpAmb !== 1 && tpAmb !== 2) return false;
  return tpAmb !== tpAmbEsperado(ambiente);
}

export function rotuloAmbiente(ambiente: string): string {
  return ambiente === 'producao' ? 'PRODUÇÃO' : ambiente === 'homologacao' ? 'homologação' : ambiente;
}

/**
 * Condição SQL (sem parâmetros) que acha documentos com tpAmb divergente do
 * ambiente. Usada pelas travas de emissão no Next e na Edge.
 */
export const SQL_DOCUMENTO_COM_AMBIENTE_DIVERGENTE =
  "tp_amb is not null and tp_amb <> (case ambiente when 'producao' then 1 when 'homologacao' then 2 end)";

export const EMISSAO_BLOQUEADA_DIVERGENCIA =
  'Emissão bloqueada: a Notaas informou, para uma NF-e já enviada, um ambiente (tpAmb) diferente do registrado no sistema. ' +
  'Confira o ambiente do projeto no painel da Notaas e a configuração fiscal antes de qualquer nova emissão.';
