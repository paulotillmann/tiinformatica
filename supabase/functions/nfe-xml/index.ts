// Edge Function: nfe-xml
//
// Recebe { documentoId } do servidor Next (header x-fiscal-secret) e devolve o
// XML autorizado (nfeProc) do documento: da cópia principal no banco
// (nfe_xml_autorizados, só inserção) quando já existe, ou da Notaas na primeira
// vez (valida e grava os bytes originais).
// Lógica em handler.ts.

import { criaHandlerXml } from './handler.ts';
import { notaasDoAmbiente, sqlDoAmbiente } from '../_shared/ambiente-fiscal.ts';
import { TIMEOUT_XML_MS } from '../_shared/nfe-xml.ts';

Deno.serve(criaHandlerXml({
  sql: sqlDoAmbiente(),
  notaas: notaasDoAmbiente('NOTAAS_TIMEOUT_XML_MS', TIMEOUT_XML_MS),
}));
