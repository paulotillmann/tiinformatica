// Edge Function: nfe-status
//
// Estrutura criada na Parte 1 da integração NF-e (Notaas). Destino final:
// GET /nfe/invoices/{id}/status — polling do status da nota.
//
// Por enquanto só autentica a chamada interna (header x-fiscal-secret, enviado
// pelo servidor Next) e responde 501 — nenhuma requisição sai para a Notaas.

import { exigeChamadaInterna, naoImplementado } from '../_shared/fiscal.ts';

Deno.serve((req) => {
  const barrada = exigeChamadaInterna(req);
  if (barrada) return barrada;

  return naoImplementado('nfe-status');
});
