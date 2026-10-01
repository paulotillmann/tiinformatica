// Liga a nfe-emitir ao ambiente (Secrets). Fiação comum em
// _shared/ambiente-fiscal.ts; usado pelo index.ts e pelo servidor de teste.

import { notaasDoAmbiente, sqlDoAmbiente } from '../_shared/ambiente-fiscal.ts';
import { TIMEOUT_EMISSAO_MS } from '../_shared/notaas.ts';
import type { DepsEmitir } from './handler.ts';

export function depsDoAmbiente(): DepsEmitir {
  return {
    sql: sqlDoAmbiente(),
    notaas: notaasDoAmbiente('NOTAAS_TIMEOUT_EMISSAO_MS', TIMEOUT_EMISSAO_MS),
  };
}
