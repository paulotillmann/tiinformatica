// Edge Function: nfe-emitir
//
// Recebe { documentoId } do servidor Next (header x-fiscal-secret), confere o
// documento e o payload gravados, envia a NF-e à Notaas (POST /nfe/emitir) e
// grava o invoiceId ANTES de responder. Lógica em handler.ts; regras puras em
// regras.ts; fiação dos Secrets em ambiente.ts.

import { criaHandlerEmitir } from './handler.ts';
import { depsDoAmbiente } from './ambiente.ts';

Deno.serve(criaHandlerEmitir(depsDoAmbiente()));
