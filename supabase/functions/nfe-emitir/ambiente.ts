// Liga a nfe-emitir ao ambiente (Secrets). Fiação comum em
// _shared/ambiente-fiscal.ts; usado pelo index.ts e pelo servidor de teste.
//
//   NFE_EMISSAO_HABILITADA   segunda trava da emissão (E6A): só "true" libera.
//                            Lido a cada pedido, sem valor padrão — ausente =
//                            emissão desabilitada.
//   NFE_PRODUCAO_AUTORIZADA  trava de produção (Etapa 9): sem ela, só
//                            homologação. Lida a cada pedido.
//   NOTAAS_ORG_TOKEN +       opcionais: conferência do ambiente do projeto
//   NOTAAS_PROJECT_ID        na Notaas antes de enviar.

import { flagProducao, notaasDoAmbiente, notaasOrgDoAmbiente, sqlDoAmbiente } from '../_shared/ambiente-fiscal.ts';
import { TIMEOUT_EMISSAO_MS } from '../_shared/notaas.ts';
import type { DepsEmitir } from './handler.ts';

export function depsDoAmbiente(): DepsEmitir {
  return {
    sql: sqlDoAmbiente(),
    notaas: notaasDoAmbiente('NOTAAS_TIMEOUT_EMISSAO_MS', TIMEOUT_EMISSAO_MS),
    flagEmissao: () => Deno.env.get('NFE_EMISSAO_HABILITADA'),
    flagProducao,
    notaasOrg: notaasOrgDoAmbiente(),
  };
}
