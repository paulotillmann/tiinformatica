// Edge Function: nfe-cancelar
//
// Recebe { documentoId, motivo, usuarioId } do servidor Next (header
// x-fiscal-secret) e pede à Notaas o cancelamento da NF-e (POST
// /nfe/cancelar). A confirmação vem depois, pela consulta de status ou pelo
// webhook nfe.cancelled. Lógica em handler.ts.

import { criaHandlerCancelar } from './handler.ts';
import { flagProducao, notaasDoAmbiente, sqlDoAmbiente } from '../_shared/ambiente-fiscal.ts';
import { TIMEOUT_CANCELAMENTO_MS } from '../_shared/nfe-cancelamento.ts';

Deno.serve(criaHandlerCancelar({
  sql: sqlDoAmbiente(),
  notaas: notaasDoAmbiente('NOTAAS_TIMEOUT_CANCELAMENTO_MS', TIMEOUT_CANCELAMENTO_MS),
  flagProducao,
}));
