// Edge Function: nfe-webhook
//
// Endpoint público dos eventos da Notaas (nfe.issued, nfe.error,
// nfe.cancelled). Autentica por HMAC (NOTAAS_WEBHOOK_SECRET, fail closed),
// registra a entrega em nfe_eventos (dedup por delivery_id) e aplica ao
// documento pela mesma regra monotônica da consulta de status. Lógica em
// handler.ts.

import { criaHandlerWebhook } from './handler.ts';
import { aoAutorizarOuCancelarDoAmbiente, sqlDoAmbiente } from '../_shared/ambiente-fiscal.ts';
import { NOTAAS_WEBHOOK_SECRET } from '../_shared/fiscal.ts';

Deno.serve(criaHandlerWebhook({
  sql: sqlDoAmbiente(), segredo: NOTAAS_WEBHOOK_SECRET, aoAutorizarOuCancelar: aoAutorizarOuCancelarDoAmbiente(),
}));
