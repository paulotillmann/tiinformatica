// Edge Function nfe-prontidao — lógica (o index.ts só liga no Deno.serve).
//
// Responde ao servidor Next o que só os Secrets do Supabase sabem, ANTES de
// criar qualquer documento ou tentativa (o Next não enxerga esses Secrets):
//   emissaoHabilitada          NFE_EMISSAO_HABILITADA (regra da nfe-emitir) e
//                              NOTAAS_API_KEY presente;
//   producaoHabilitada         NFE_PRODUCAO_AUTORIZADA (Etapa 9): sem ela, a
//                              nfe-emitir e a nfe-cancelar só aceitam homologação;
//   conferenciaAmbienteNotaas  NOTAAS_ORG_TOKEN + NOTAAS_PROJECT_ID presentes
//                              (a nfe-emitir confere o ambiente na Notaas).
//
// Só leitura: não toca no banco, não fala com a Notaas, não devolve valor de
// Secret nenhum — apenas booleanos.
//
// Sem nada de Deno aqui de propósito: o módulo roda igual no Vitest (Node).

import { emissaoHabilitada } from '../nfe-emitir/regras.ts';
import { producaoAutorizada } from '../_shared/ambiente-nfe.ts';

export interface DepsProntidao {
  /** Barra o que não veio do servidor Next (x-fiscal-secret); null = segue. */
  exigeChamadaInterna: (req: Request) => Response | null;
  /** Valor CRU de NFE_EMISSAO_HABILITADA, lido a cada pedido. */
  flagEmissao: () => string | undefined;
  /** Valor CRU de NFE_PRODUCAO_AUTORIZADA, lido a cada pedido. */
  flagProducao?: () => string | undefined;
  /** NOTAAS_API_KEY presente (sem ela a nfe-emitir também não envia). */
  notaasConfigurada: boolean;
  /** NOTAAS_ORG_TOKEN e NOTAAS_PROJECT_ID presentes. */
  conferenciaAmbienteConfigurada?: boolean;
}

export function criaHandlerProntidao(deps: DepsProntidao) {
  return async function handler(req: Request): Promise<Response> {
    const barrada = deps.exigeChamadaInterna(req);
    if (barrada) return barrada;
    const habilitada = emissaoHabilitada(deps.flagEmissao()) && deps.notaasConfigurada;
    const corpo = {
      tipo: 'prontidao',
      emissaoHabilitada: habilitada,
      producaoHabilitada: producaoAutorizada(deps.flagProducao?.()),
      conferenciaAmbienteNotaas: deps.conferenciaAmbienteConfigurada === true,
    };
    return new Response(JSON.stringify(corpo), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  };
}
