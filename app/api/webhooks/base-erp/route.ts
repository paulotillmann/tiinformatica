import { db } from '@/lib/db/client';
import { webhookEventos } from '@/db/schema/notas-fiscais';
import { getWebhookToken } from '@/lib/integrations/env';
import {
  extrairIdentificadores,
  processarEventoFiscal,
} from '@/lib/integrations/base-erp/webhook-handler';
import type { BaseWebhookPayload } from '@/lib/integrations/base-erp/types';

/**
 * Agenda trabalho para depois da resposta HTTP.
 * No Worker usa ctx.waitUntil; local, roda solto mesmo (§16).
 */
function agendar(promessa: Promise<unknown>): void {
  try {
    const cfCtx = (globalThis as any)[Symbol.for('__cloudflare-context__')];
    if (cfCtx?.ctx?.waitUntil) {
      cfCtx.ctx.waitUntil(promessa);
      return;
    }
  } catch {
    // Não estamos no Worker
  }
  void promessa.catch((err) =>
    console.error('[nfe] erro no processamento assíncrono', err),
  );
}

/**
 * Webhook fiscal do Base ERP.
 *
 * Ordem obrigatória (§16): valida token → checa duplicidade → salva →
 * responde 200 → processa depois. Nada de processar antes de responder.
 *
 * Usa `getWebhookToken()` (não `getIntegrationEnv()`, C4): esta rota nunca
 * fala com a API do Base ERP, só valida o header e grava o evento. Exigir
 * `BASE_ERP_API_KEY` aqui transformaria uma configuração incompleta em 500 —
 * e o Base ERP passaria a reentregar o evento indefinidamente.
 */
export async function POST(request: Request): Promise<Response> {
  // 1. Token (§14). Nunca confiar apenas no conteúdo do JSON.
  const token = request.headers.get('asaas-access-token');
  const baseWebhookToken = getWebhookToken();

  if (!token || token !== baseWebhookToken) {
    return new Response('Unauthorized', { status: 401 });
  }

  let payload: BaseWebhookPayload;
  try {
    payload = (await request.json()) as BaseWebhookPayload;
  } catch {
    return new Response('Bad Request', { status: 400 });
  }

  const { eventId, eventType } = extrairIdentificadores(payload);

  // 2. Persiste. O unique em (provider, event_id) faz a deduplicação no banco,
  //    não em memória — o Worker pode receber as duas entregas em isolates
  //    diferentes, então checar antes de inserir não seria confiável (§15).
  const inseridos = await db
    .insert(webhookEventos)
    .values({
      provider: 'BASE_ERP',
      eventId,
      eventType,
      payload: payload as object,
    })
    .onConflictDoNothing({
      target: [webhookEventos.provider, webhookEventos.eventId],
    })
    .returning();

  // 3. Array vazio = já existia. Evento duplicado: responde 200 e sai (§15).
  if (inseridos.length === 0) {
    return new Response('OK (duplicado)', { status: 200 });
  }

  // 4. Processa fora do ciclo da resposta.
  agendar(processarEventoFiscal(inseridos[0].id));

  return new Response('OK', { status: 200 });
}
