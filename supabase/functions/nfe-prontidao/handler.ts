// Edge Function nfe-prontidao — lógica (o index.ts só liga no Deno.serve).
//
// Responde UMA pergunta ao servidor Next: a emissão de NF-e está habilitada
// no ambiente das Edge Functions? O Next não enxerga os Secrets do Supabase,
// então pergunta aqui ANTES de criar qualquer documento ou tentativa.
//
// Só leitura: não toca no banco, não fala com a Notaas, não devolve valor de
// Secret nenhum — apenas um booleano. A regra da flag é a MESMA da
// nfe-emitir (emissaoHabilitada: só o literal "true").
//
// Sem nada de Deno aqui de propósito: o módulo roda igual no Vitest (Node).

import { emissaoHabilitada } from '../nfe-emitir/regras.ts';

export interface DepsProntidao {
  /** Barra o que não veio do servidor Next (x-fiscal-secret); null = segue. */
  exigeChamadaInterna: (req: Request) => Response | null;
  /** Valor CRU de NFE_EMISSAO_HABILITADA, lido a cada pedido. */
  flagEmissao: () => string | undefined;
  /** NOTAAS_API_KEY presente (sem ela a nfe-emitir também não envia). */
  notaasConfigurada: boolean;
}

export function criaHandlerProntidao(deps: DepsProntidao) {
  return async function handler(req: Request): Promise<Response> {
    const barrada = deps.exigeChamadaInterna(req);
    if (barrada) return barrada;
    const habilitada = emissaoHabilitada(deps.flagEmissao()) && deps.notaasConfigurada;
    return new Response(JSON.stringify({ tipo: 'prontidao', emissaoHabilitada: habilitada }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  };
}
