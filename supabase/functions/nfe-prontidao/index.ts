// Edge Function: nfe-prontidao
//
// Chamada interna do servidor Next (header x-fiscal-secret) antes de emitir ou
// reenviar NF-e: devolve só booleanos { tipo: 'prontidao', emissaoHabilitada,
// producaoHabilitada, conferenciaAmbienteNotaas }. Não lê banco nem chama a
// Notaas. Lógica em handler.ts.

import { criaHandlerProntidao } from './handler.ts';
import { exigeChamadaInterna, NOTAAS_API_KEY, NOTAAS_ORG_TOKEN, NOTAAS_PROJECT_ID } from '../_shared/fiscal.ts';

// Sem _shared/ambiente-fiscal.ts de propósito: esta função não usa banco.
Deno.serve(criaHandlerProntidao({
  exigeChamadaInterna,
  flagEmissao: () => Deno.env.get('NFE_EMISSAO_HABILITADA'),
  flagProducao: () => Deno.env.get('NFE_PRODUCAO_AUTORIZADA'),
  notaasConfigurada: NOTAAS_API_KEY !== '',
  conferenciaAmbienteConfigurada: NOTAAS_ORG_TOKEN !== '' && NOTAAS_PROJECT_ID !== '',
}));
