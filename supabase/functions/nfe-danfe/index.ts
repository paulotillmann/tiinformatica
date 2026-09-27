// Edge Function: nfe-danfe
//
// Estrutura criada na Parte 1 da integração NF-e (Notaas). Destino final:
// GET /nfe/invoices/{id}/danfe — PDF do DANFE.
//
// Por enquanto só autentica a chamada interna (header x-fiscal-secret, enviado
// pelo servidor Next) e responde 501 — nenhuma requisição sai para a Notaas.

import { exigeChamadaInterna, naoImplementado } from '../_shared/fiscal.ts';

Deno.serve((req) => {
  const barrada = exigeChamadaInterna(req);
  if (barrada) return barrada;

  return naoImplementado('nfe-danfe');
});
