// SÓ PARA TESTE LOCAL — nunca publicado (pasta com "_" não é função no
// Supabase). Sobe os MESMOS handlers e a MESMA fiação de Secrets dos index.ts
// das funções fiscais numa porta local, roteando pelo nome da função como a
// plataforma faz (/nfe-emitir, /nfe-status, /nfe-webhook, /nfe-conciliar,
// /nfe-prontidao, /nfe-xml, /nfe-danfe, /nfe-cancelar, /nfe-email).
//
// Deve rodar com --allow-net=127.0.0.1,localhost: o Deno recusa qualquer
// outro host antes de abrir conexão.

import { criaHandlerEmitir } from '../nfe-emitir/handler.ts';
import { depsDoAmbiente } from '../nfe-emitir/ambiente.ts';
import { criaHandlerStatus } from '../nfe-status/handler.ts';
import { criaHandlerWebhook } from '../nfe-webhook/handler.ts';
import { criaHandlerConciliar } from '../nfe-conciliar/handler.ts';
import { criaHandlerProntidao } from '../nfe-prontidao/handler.ts';
import { criaHandlerXml } from '../nfe-xml/handler.ts';
import { criaHandlerDanfe } from '../nfe-danfe/handler.ts';
import { criaHandlerCancelar } from '../nfe-cancelar/handler.ts';
import { criaHandlerEmail } from '../nfe-email/handler.ts';
import { depsDoAmbiente as depsEmail } from '../nfe-email/ambiente.ts';
import { TIMEOUT_CANCELAMENTO_MS } from '../_shared/nfe-cancelamento.ts';
import { aoAutorizarOuCancelarDoAmbiente, flagProducao, notaasDoAmbiente, sqlDoAmbiente } from '../_shared/ambiente-fiscal.ts';
import { exigeChamadaInterna, NOTAAS_API_KEY, NOTAAS_ORG_TOKEN, NOTAAS_PROJECT_ID, NOTAAS_WEBHOOK_SECRET } from '../_shared/fiscal.ts';
import { TIMEOUT_STATUS_MS } from '../_shared/notaas.ts';
import { TIMEOUT_XML_MS } from '../_shared/nfe-xml.ts';

const porta = Number(Deno.env.get('PORTA_TESTE'));
if (!Number.isInteger(porta) || porta <= 0) throw new Error('PORTA_TESTE ausente');

const statusNotaas = notaasDoAmbiente('NOTAAS_TIMEOUT_STATUS_MS', TIMEOUT_STATUS_MS);
const rotas: Record<string, (req: Request) => Promise<Response>> = {
  '/nfe-emitir': criaHandlerEmitir(depsDoAmbiente()),
  '/nfe-status': criaHandlerStatus({ sql: sqlDoAmbiente(), notaas: statusNotaas, aoAutorizarOuCancelar: aoAutorizarOuCancelarDoAmbiente() }),
  '/nfe-webhook': criaHandlerWebhook({ sql: sqlDoAmbiente(), segredo: NOTAAS_WEBHOOK_SECRET, aoAutorizarOuCancelar: aoAutorizarOuCancelarDoAmbiente() }),
  '/nfe-conciliar': criaHandlerConciliar({ sql: sqlDoAmbiente(), notaas: statusNotaas, flagProducao, aoAutorizarOuCancelar: aoAutorizarOuCancelarDoAmbiente() }),
  '/nfe-prontidao': criaHandlerProntidao({
    exigeChamadaInterna,
    flagEmissao: () => Deno.env.get('NFE_EMISSAO_HABILITADA'),
    flagProducao,
    notaasConfigurada: NOTAAS_API_KEY !== '',
    conferenciaAmbienteConfigurada: NOTAAS_ORG_TOKEN !== '' && NOTAAS_PROJECT_ID !== '',
  }),
  '/nfe-xml': criaHandlerXml({
    sql: sqlDoAmbiente(), notaas: notaasDoAmbiente('NOTAAS_TIMEOUT_XML_MS', TIMEOUT_XML_MS),
  }),
  '/nfe-danfe': criaHandlerDanfe({
    sql: sqlDoAmbiente(), notaas: notaasDoAmbiente('NOTAAS_TIMEOUT_XML_MS', TIMEOUT_XML_MS),
  }),
  '/nfe-email': criaHandlerEmail(depsEmail()),
  '/nfe-cancelar': criaHandlerCancelar({
    sql: sqlDoAmbiente(), notaas: notaasDoAmbiente('NOTAAS_TIMEOUT_CANCELAMENTO_MS', TIMEOUT_CANCELAMENTO_MS), flagProducao,
  }),
};

Deno.serve(
  { port: porta, hostname: '127.0.0.1', onListen: () => console.log('SERVIDOR_TESTE_PRONTO') },
  (req) => {
    const rota = rotas[new URL(req.url).pathname];
    return rota ? rota(req) : new Response('rota de teste inexistente', { status: 404 });
  },
);
