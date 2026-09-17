import { eq, and, desc } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  notasFiscais,
  webhookEventos,
  integracaoRequisicoes,
} from '@/db/schema/notas-fiscais';
import { auditLogs } from '@/db/schema/audit-logs';
import { podeTransicionar } from './invoices';
import type { BaseWebhookPayload } from './types';
import type { StatusNfe, WebhookEvento } from '@/db/schema/notas-fiscais';

/**
 * Extrai os identificadores do payload do webhook.
 *
 * O §27 proíbe assumir nomes de campo não documentados, e a spec não publica
 * o schema exato do evento. Por isso lemos cada dado por uma lista de nomes
 * plausíveis e caímos no primeiro que existir — em vez de fixar um formato
 * que pode não bater com o payload real e quebrar em produção.
 *
 * Quando o payload real for observado no sandbox (cenário T06), simplifique
 * esta função para os nomes verdadeiros.
 */
export function extrairIdentificadores(payload: BaseWebhookPayload): {
  eventId: string;
  eventType: string;
  externalReference: string | null;
  baseSalesOrderId: string | null;
} {
  const p = payload as Record<string, any>;

  const primeiro = (...candidatos: unknown[]): string | null => {
    for (const c of candidatos) {
      if (typeof c === 'string' && c.length > 0) return c;
      if (typeof c === 'number') return String(c);
    }
    return null;
  };

  const eventId =
    primeiro(p.id, p.eventId, p.event_id) ??
    // Sem id próprio, derivamos um determinístico: mesmo evento gera a mesma
    // chave, o que preserva a deduplicação.
    `derivado:${primeiro(p.event) ?? 'desconhecido'}:${
      primeiro(
        p.externalReference,
        p.invoice?.externalReference,
        p.salesOrder?.externalReference,
      ) ?? 'sem-ref'
    }`;

  return {
    eventId,
    eventType: primeiro(p.event, p.eventType, p.type) ?? 'DESCONHECIDO',
    externalReference: primeiro(
      p.externalReference,
      p.invoice?.externalReference,
      p.salesOrder?.externalReference,
    ),
    baseSalesOrderId: primeiro(
      p.salesOrderId,
      p.salesOrder?.id,
      p.invoice?.salesOrderId,
    ),
  };
}

function extrairDadosFiscais(payload: BaseWebhookPayload): {
  numero: string | null;
  serie: string | null;
  chaveAcesso: string | null;
  protocolo: string | null;
  xmlUrl: string | null;
  danfeUrl: string | null;
} {
  const p = payload as Record<string, any>;
  const nf = p.invoice ?? p.nfe ?? p;
  const str = (v: unknown): string | null =>
    typeof v === 'string' && v.length > 0
      ? v
      : typeof v === 'number'
        ? String(v)
        : null;

  return {
    numero: str(nf.number ?? nf.invoiceNumber ?? nf.numero),
    serie: str(nf.series ?? nf.serie),
    chaveAcesso: str(nf.accessKey ?? nf.key ?? nf.chaveAcesso),
    protocolo: str(nf.protocol ?? nf.protocolo ?? nf.authorizationProtocol),
    xmlUrl: str(nf.xmlUrl ?? nf.xml),
    danfeUrl: str(nf.danfeUrl ?? nf.pdfUrl ?? nf.danfe),
  };
}

function extrairErro(payload: BaseWebhookPayload): {
  codigo: string | null;
  mensagem: string;
} {
  const p = payload as Record<string, any>;
  const fonte = p.error ?? p.invoice ?? p;
  const codigo =
    typeof fonte.code === 'string'
      ? fonte.code
      : typeof fonte.errorCode === 'string'
        ? fonte.errorCode
        : null;
  const mensagem =
    (typeof fonte.message === 'string' && fonte.message) ||
    (typeof fonte.errorMessage === 'string' && fonte.errorMessage) ||
    (typeof fonte.description === 'string' && fonte.description) ||
    // Sem mensagem reconhecível, guardamos o payload cru: perder o motivo da
    // rejeição da SEFAZ é pior que guardar JSON feio (§19).
    JSON.stringify(payload);

  return { codigo, mensagem };
}

const EVENTO_PARA_STATUS: Record<string, StatusNfe> = {
  INVOICE_NFE_CREATED: 'NFE_PROCESSING',
  INVOICE_NFE_AUTHORIZED: 'NFE_AUTHORIZED',
  INVOICE_NFE_ERROR: 'NFE_ERROR',
};

/**
 * Nome da operação de trava usado por `emitirNfeAction` (app/actions/notas-fiscais.ts,
 * Tarefa 5) ao chamar `obterOuCriarIdempotencyKey`/`registrarResultado`. Precisa
 * bater exatamente com `OPERACAO_EMISSAO` de lá — é a mesma linha de
 * `integracao_requisicoes` que este webhook pode destravar.
 */
const OPERACAO_EMISSAO = 'EMIT_INVOICE';

/**
 * Libera a trava de emissão (`integracao_requisicoes`) quando este webhook
 * prova que o POST /invoice original chegou ao Base ERP.
 *
 * Herdado da Tarefa 5 (não estava no brief original): `emitirNfeAction`
 * recusa novas emissões enquanto a trava da venda estiver em INDETERMINADO
 * (falha ambígua — rede/timeout/409, C20) ou em PENDING há mais de 15
 * minutos, tratada como órfã (C21). Nos dois casos ninguém sabe se o Base
 * ERP processou a solicitação, porque não há endpoint de consulta
 * documentado (§40) e POST /invoice não aceita Idempotency-Key (§36.1) — só
 * o webhook resolve a dúvida.
 *
 * A chegada de QUALQUER evento fiscal referenciando esta venda — criada,
 * autorizada ou com erro da SEFAZ — é essa prova: o Base ERP só dispara um
 * evento depois de ter aceitado a solicitação original. Por isso esta função
 * roda para os três tipos de evento mapeados, independente do resultado.
 *
 * Nunca sobrescreve SUCCESS (já libera sozinho) nem ERROR (já permite retry
 * sozinho) — só INDETERMINADO e PENDING, os dois estados que hoje travam a
 * venda indefinidamente sem isto.
 */
async function liberarTravaEmissaoSeIndeterminada(
  vendaId: string,
  evento: WebhookEvento,
): Promise<void> {
  const [trava] = await db
    .select()
    .from(integracaoRequisicoes)
    .where(
      and(
        eq(integracaoRequisicoes.provider, 'BASE_ERP'),
        eq(integracaoRequisicoes.operation, OPERACAO_EMISSAO),
        eq(integracaoRequisicoes.entityId, vendaId),
      ),
    )
    .limit(1);

  if (
    !trava ||
    (trava.status !== 'INDETERMINADO' && trava.status !== 'PENDING')
  ) {
    return;
  }

  await db
    .update(integracaoRequisicoes)
    .set({
      status: 'SUCCESS',
      responsePayload: {
        reconciliadoViaWebhook: true,
        webhookEventoId: evento.id,
        eventType: evento.eventType,
      },
      updatedAt: new Date(),
    })
    .where(eq(integracaoRequisicoes.id, trava.id));
}

/**
 * Processa um evento já persistido. Chamado fora do ciclo de resposta HTTP,
 * via ctx.waitUntil (§16).
 */
export async function processarEventoFiscal(eventoId: string): Promise<void> {
  const [evento] = await db
    .select()
    .from(webhookEventos)
    .where(eq(webhookEventos.id, eventoId))
    .limit(1);

  if (!evento || evento.processedAt) return;

  try {
    const payload = evento.payload as BaseWebhookPayload;
    const { externalReference, baseSalesOrderId } =
      extrairIdentificadores(payload);
    const novoStatus = EVENTO_PARA_STATUS[evento.eventType];

    if (!novoStatus) {
      await db
        .update(webhookEventos)
        .set({
          processedAt: new Date(),
          erroProcessamento: `Evento ${evento.eventType} não é tratado por este fluxo.`,
        })
        .where(eq(webhookEventos.id, eventoId));
      return;
    }

    // Reconciliação: externalReference primeiro (§5 boas práticas), depois o
    // id do pedido como alternativa.
    const filtro = externalReference
      ? eq(notasFiscais.externalReference, externalReference)
      : baseSalesOrderId
        ? eq(notasFiscais.baseSalesOrderId, baseSalesOrderId)
        : null;

    if (!filtro) {
      await db
        .update(webhookEventos)
        .set({
          processedAt: new Date(),
          erroProcessamento:
            'Evento sem externalReference nem salesOrderId — impossível reconciliar.',
        })
        .where(eq(webhookEventos.id, eventoId));
      return;
    }

    const [nota] = await db
      .select()
      .from(notasFiscais)
      .where(and(filtro, eq(notasFiscais.ativo, true)))
      .orderBy(desc(notasFiscais.createdAt))
      .limit(1);

    if (!nota) {
      await db
        .update(webhookEventos)
        .set({
          processedAt: new Date(),
          erroProcessamento: `Nota não encontrada para ${externalReference ?? baseSalesOrderId}.`,
        })
        .where(eq(webhookEventos.id, eventoId));
      return;
    }

    // Roda ANTES de qualquer early-return de transição abaixo: mesmo uma
    // entrega duplicada ou uma transição inválida ainda prova que o Base ERP
    // recebeu o POST /invoice original (ver docstring da função).
    await liberarTravaEmissaoSeIndeterminada(nota.vendaId, evento);

    // Já está no status alvo: evento reentregue. Marca processado e sai.
    if (nota.status === novoStatus) {
      await db
        .update(webhookEventos)
        .set({ processedAt: new Date() })
        .where(eq(webhookEventos.id, eventoId));
      return;
    }

    if (!podeTransicionar(nota.status, novoStatus)) {
      await db
        .update(webhookEventos)
        .set({
          processedAt: new Date(),
          erroProcessamento: `Transição ${nota.status} → ${novoStatus} não é permitida.`,
        })
        .where(eq(webhookEventos.id, eventoId));
      return;
    }

    const patch: Record<string, unknown> = {
      status: novoStatus,
      updatedAt: new Date(),
    };

    if (novoStatus === 'NFE_AUTHORIZED') {
      Object.assign(patch, extrairDadosFiscais(payload), {
        authorizedAt: new Date(),
        erroCodigo: null,
        erroMensagem: null,
      });
      // NÃO baixar estoque aqui: já foi baixado na aprovação da venda
      // (app/actions/vendas.ts:621). Ver "Regras do projeto" no topo do plano.
    }

    if (novoStatus === 'NFE_ERROR') {
      const { codigo, mensagem } = extrairErro(payload);
      Object.assign(patch, { erroCodigo: codigo, erroMensagem: mensagem });
    }

    await db.update(notasFiscais).set(patch).where(eq(notasFiscais.id, nota.id));

    await db.insert(auditLogs).values({
      tabela: 'notas_fiscais',
      registroId: nota.id,
      acao: evento.eventType,
      dadosAntigos: { status: nota.status },
      dadosNovos: patch,
      userId: null,
      userName: 'Webhook Base ERP',
      userEmail: 'webhook@baseerp',
      ipAddress: null,
      userAgent: 'BaseERP-Webhook',
    });

    await db
      .update(webhookEventos)
      .set({ processedAt: new Date() })
      .where(eq(webhookEventos.id, eventoId));
  } catch (err) {
    // Deixa processedAt nulo de propósito: o evento fica pendente e pode ser
    // reprocessado à mão. Perder um evento fiscal em silêncio é inaceitável.
    await db
      .update(webhookEventos)
      .set({
        erroProcessamento: err instanceof Error ? err.message : String(err),
      })
      .where(eq(webhookEventos.id, eventoId));
    console.error('[nfe] falha ao processar evento', eventoId, err);
  }
}
