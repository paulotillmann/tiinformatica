// Edge Function: nfe-email
//
// Recebe { documentoId, destinatario, usuarioId } do servidor Next (header
// x-fiscal-secret) e envia ao destinatário, pelo SMTP da empresa, o DANFE e
// o XML da NF-e (ou, se cancelada, o XML do cancelamento e o DANFE
// cancelado), com cópia oculta para a empresa. Lógica em handler.ts.

import { criaHandlerEmail } from './handler.ts';
import { depsDoAmbiente } from './ambiente.ts';

Deno.serve(criaHandlerEmail(depsDoAmbiente()));
