// Edge Function: nfe-danfe
//
// Recebe { documentoId } do servidor Next (header x-fiscal-secret) e devolve o
// PDF do DANFE, gerado na hora a partir do XML autorizado (o mesmo que a
// nfe-xml guarda e serve). Nada do PDF é guardado. Lógica em handler.ts.

import { criaHandlerDanfe } from './handler.ts';
import { notaasDoAmbiente, sqlDoAmbiente } from '../_shared/ambiente-fiscal.ts';
import { TIMEOUT_XML_MS } from '../_shared/nfe-xml.ts';

Deno.serve(criaHandlerDanfe({
  sql: sqlDoAmbiente(),
  notaas: notaasDoAmbiente('NOTAAS_TIMEOUT_XML_MS', TIMEOUT_XML_MS),
}));
