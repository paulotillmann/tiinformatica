import { eq, and, desc } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  notasFiscais,
  webhookEventos,
  integracaoRequisicoes,
} from '@/db/schema/notas-fiscais';
import { auditLogs } from '@/db/schema/audit-logs';
import { podeTransicionar } from './invoices';
import { urlFiscalSegura } from '@/lib/utils/url-fiscal';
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

  const eventType = primeiro(p.event, p.eventType, p.type) ?? 'DESCONHECIDO';
  const externalReference = primeiro(
    p.externalReference,
    p.invoice?.externalReference,
    p.salesOrder?.externalReference,
  );

  const idBruto = primeiro(p.id, p.eventId, p.event_id);

  /**
   * I-4 — a chave de deduplicação SEMPRE carrega o tipo do evento.
   *
   * Isto não assume nada novo sobre a API: pelo contrário, para de assumir
   * que `p.id` identifica o EVENTO. A spec não publica o schema do payload, e
   * `id` pode perfeitamente ser o id da nota ou do pedido — nesse caso
   * CREATED, AUTHORIZED e ERROR da mesma nota compartilhavam a chave, o
   * unique (provider, event_id) fazia a rota responder "200 (duplicado)" e o
   * AUTHORIZED era descartado em silêncio, prendendo a nota em
   * NFE_PROCESSING para sempre. A reentrega do MESMO evento continua gerando
   * a MESMA chave (mesmo tipo + mesmo id), então a dedup legítima e a
   * garantia de at-least-once ficam intactas.
   *
   * Sem id nenhum, a chave derivada inclui um hash do payload inteiro. É o
   * que separa dois eventos distintos do mesmo tipo para a mesma venda
   * (rejeição → reemissão → nova rejeição, em que a segunda rejeição era
   * engolida como duplicada) sem deixar de deduplicar a reentrega do mesmo
   * evento, que chega com payload idêntico (agora também byte a byte
   * diferente na ORDEM das chaves — `hashPayload` canonicaliza antes de
   * serializar, ver docstring abaixo). Na dúvida entre processar de novo um
   * evento fiscal e descartá-lo, processar é o lado seguro: as transições
   * são guardadas por `podeTransicionar` e o handler já trata reentrega.
   */
  let eventId: string;
  if (idBruto) {
    eventId = `${eventType}:${idBruto}`;
  } else {
    eventId = `derivado:${eventType}:${externalReference ?? 'sem-ref'}:${hashPayload(payload)}`;
    // A spec não documenta se este ramo é usado de fato (pendência T06). Este
    // WARN é o sinal a procurar no log em homologação: se ele nunca dispara,
    // o payload real do Base ERP sempre traz id e o ramo é código morto.
    // Nunca logar API Key, token ou o payload inteiro — só o suficiente para
    // diagnóstico.
    console.warn('[nfe] webhook sem id no payload — usando chave derivada por hash', {
      eventType,
      externalReference,
      eventIdPrefix: eventId.slice(0, 24),
    });
  }

  return {
    eventId,
    eventType,
    externalReference,
    baseSalesOrderId: primeiro(
      p.salesOrderId,
      p.salesOrder?.id,
      p.invoice?.salesOrderId,
    ),
  };
}

/**
 * Ordena recursivamente as chaves de objetos para que `JSON.stringify`
 * produza sempre o mesmo texto para o mesmo conteúdo semântico, não importa
 * em que ordem as chaves foram escritas.
 *
 * Só reordena CHAVES de objeto. Arrays mantêm a ordem original dos elementos
 * — ordem de array é conteúdo (ex.: itens de uma nota), não um acidente de
 * serialização, então reordenar elementos faria payloads diferentes
 * colapsarem no mesmo hash. Usada só para calcular o hash de dedup — o
 * payload gravado em `webhook_eventos` continua exatamente como chegou (ver
 * docstring de `hashPayload`).
 */
function canonicalizarParaHash(valor: unknown): unknown {
  if (Array.isArray(valor)) {
    return valor.map(canonicalizarParaHash);
  }
  if (valor !== null && typeof valor === 'object') {
    const objeto = valor as Record<string, unknown>;
    const ordenado: Record<string, unknown> = {};
    for (const chave of Object.keys(objeto).sort()) {
      ordenado[chave] = canonicalizarParaHash(objeto[chave]);
    }
    return ordenado;
  }
  return valor;
}

/**
 * Hash determinístico (FNV-1a de 32 bits) do payload, em hexadecimal.
 *
 * Síncrono de propósito: `crypto.subtle.digest` é assíncrono e este ponto
 * roda antes de responder o webhook. Não é hash criptográfico e não precisa
 * ser — ele só distingue payloads diferentes dentro de uma mesma venda e
 * mesmo tipo de evento.
 *
 * Serializa a versão CANONICALIZADA do payload (chaves de objeto ordenadas),
 * não o payload cru: `JSON.stringify` não garante ordem de chaves entre duas
 * entregas semanticamente idênticas, e duas ordens diferentes gerariam dois
 * hashes diferentes — a mesma reentrega escaparia da dedup e seria
 * processada duas vezes. Isto NÃO afeta o que é gravado em
 * `webhook_eventos.payload`, que continua sendo o payload como chegou.
 */
function hashPayload(payload: BaseWebhookPayload): string {
  const texto = JSON.stringify(canonicalizarParaHash(payload));
  let h = 0x811c9dc5;
  for (let i = 0; i < texto.length; i += 1) {
    h ^= texto.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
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
    // I-3: estas duas viram `href` na tela de notas (e `a.click()` no
    // download em lote, sem clique deliberado do operador). Só passa http(s)
    // absoluto — ver lib/utils/url-fiscal.ts.
    xmlUrl: urlFiscalSegura(nf.xmlUrl ?? nf.xml),
    danfeUrl: urlFiscalSegura(nf.danfeUrl ?? nf.pdfUrl ?? nf.danfe),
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
