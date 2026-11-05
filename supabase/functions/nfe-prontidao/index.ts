// Edge Function: nfe-prontidao
//
// Chamada interna do servidor Next (header x-fiscal-secret) antes de emitir ou
// reenviar NF-e: devolve só { tipo: 'prontidao', emissaoHabilitada }. Não lê
// banco nem chama a Notaas. Lógica em handler.ts.

import { criaHandlerProntidao } from './handler.ts';
import { exigeChamadaInterna, NOTAAS_API_KEY } from '../_shared/fiscal.ts';

Deno.serve(criaHandlerProntidao({
  exigeChamadaInterna,
  flagEmissao: () => Deno.env.get('NFE_EMISSAO_HABILITADA'),
  notaasConfigurada: NOTAAS_API_KEY !== '',
}));
