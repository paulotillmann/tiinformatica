// Edge Function: nfe-conciliar
//
// Conciliação manual de um documento sem invoiceId (envio incerto ou execução
// abandonada): o operador informa o invoiceId achado no painel da Notaas, a
// função consulta a Notaas e só vincula com evidência de que a nota é deste
// documento. Nunca emite. Lógica em handler.ts.

import { criaHandlerConciliar } from './handler.ts';
import { aoAutorizarOuCancelarDoAmbiente, flagProducao, notaasDoAmbiente, sqlDoAmbiente } from '../_shared/ambiente-fiscal.ts';
import { TIMEOUT_STATUS_MS } from '../_shared/notaas.ts';

Deno.serve(criaHandlerConciliar({
  sql: sqlDoAmbiente(),
  notaas: notaasDoAmbiente('NOTAAS_TIMEOUT_STATUS_MS', TIMEOUT_STATUS_MS),
  flagProducao,
  aoAutorizarOuCancelar: aoAutorizarOuCancelarDoAmbiente(),
}));
