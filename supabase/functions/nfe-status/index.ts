// Edge Function: nfe-status
//
// Recebe { documentoId } do servidor Next (header x-fiscal-secret), consulta
// GET /nfe/invoices/{invoiceId}/status com o invoiceId GRAVADO e aplica o
// resultado de forma monotônica. Sem invoiceId, não chama a Notaas. Lógica em
// handler.ts; regra de estado em _shared/nfe-estado.ts.

import { criaHandlerStatus } from './handler.ts';
import { aoAutorizarOuCancelarDoAmbiente, notaasDoAmbiente, sqlDoAmbiente } from '../_shared/ambiente-fiscal.ts';
import { TIMEOUT_STATUS_MS } from '../_shared/notaas.ts';

Deno.serve(criaHandlerStatus({
  sql: sqlDoAmbiente(),
  notaas: notaasDoAmbiente('NOTAAS_TIMEOUT_STATUS_MS', TIMEOUT_STATUS_MS),
  aoAutorizarOuCancelar: aoAutorizarOuCancelarDoAmbiente(),
}));
