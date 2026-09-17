'use server';

import { db } from '@/lib/db/client';
import { notasFiscais, type StatusNfe } from '@/db/schema/notas-fiscais';
import { vendas } from '@/db/schema/vendas';
import { auditLogs } from '@/db/schema/audit-logs';
import { auth } from '@/lib/auth/server';
import { headers } from 'next/headers';
import { eq, desc, and } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import {
  criarPedidoVenda,
  obterOuCriarIdempotencyKey,
  registrarResultado,
} from '@/lib/integrations/base-erp/sales-orders';
import {
  emitirNfe,
  cancelarNfe,
  reemitirNfe,
  podeTransicionar,
} from '@/lib/integrations/base-erp/invoices';
import { BaseErpError } from '@/lib/integrations/base-erp/client';

/**
 * Nome da operação de trava em `integracao_requisicoes` para a emissão (C18).
 *
 * Sem isto, um `emitirNfe` que teve sucesso mas cuja gravação local de
 * NFE_REQUESTED falhou depois é reexecutado no retry — e o Base ERP recebe
 * uma segunda solicitação de emissão para o MESMO pedido. Isso não é uma
 * linha descartável: uma NF-e duplicada na SEFAZ exige cancelamento formal.
 * A trava garante que `emitirNfe` roda no máximo uma vez por venda.
 */
const OPERACAO_EMISSAO = 'EMIT_INVOICE';

/**
 * C21: acima disso, uma linha PENDING não é mais "em andamento" — é órfã
 * (uma tentativa que travou sem nunca gravar SUCCESS/ERROR/INDETERMINADO).
 * A margem é generosa de propósito: o pior caso real é ~90s (timeout de 30s
 * × 3 tentativas, mais backoff, em client.ts), então 15 minutos nunca vai
 * classificar uma emissão realmente em andamento como órfã.
 */
const LIMITE_PENDING_MS = 15 * 60 * 1000;

/**
 * Usada tanto quando a trava já está em INDETERMINADO (C20) quanto quando
 * uma PENDING órfã expira (C21): nos dois casos não sabemos se o Base ERP
 * processou a emissão — não há endpoint de consulta documentado (§40) e
 * POST /invoice não aceita Idempotency-Key (§10, §36.1), então perguntar de
 * novo ao Base ERP não é seguro. Só o webhook (Tarefa 6) resolve a dúvida.
 * Por isso a recusa aqui nunca reemite sozinha.
 */
const MSG_RECONCILIAR_VIA_WEBHOOK =
  'A tentativa de emissão anterior desta venda não foi concluída e pode já ' +
  'ter sido aceita pelo Base ERP. Aguarde a confirmação pelo webhook antes ' +
  'de tentar novamente. Se persistir por muito tempo, verifique manualmente ' +
  'o registro em integracao_requisicoes.';

/**
 * Classifica uma falha de `emitirNfe` (C20).
 *
 * A distinção importa porque só a definitiva permite retry automático:
 * - Definitiva: o Base ERP respondeu e recusou de um jeito que não deixa
 *   dúvida (ex.: 400/401/404/422 — erro de payload, credencial, recurso ou
 *   validação). Sabemos que a solicitação NÃO foi processada.
 * - Ambígua: rede/timeout (BaseErpError(0, ...) de client.ts) ou 502/503/504
 *   depois de esgotadas as 3 tentativas — não sabemos se o Base ERP recebeu
 *   e processou a solicitação antes da falha. Reenviar aqui arrisca duplicar
 *   a emissão na SEFAZ.
 *   409 entra aqui também (C23): `BaseErpError.isConflito` e a mensagem em
 *   `mensagemDeErro` já tratam 409 como possível emissão em andamento;
 *   spec linha 427 e §29 mandam verificar idempotência/estado antes de
 *   qualquer nova criação, e §40 não dá endpoint pra verificar. Sem
 *   Idempotency-Key em POST /invoice (§10, §36.1), um 409 aqui muito
 *   provavelmente significa que o Base ERP já tem uma nota para este
 *   pedido — o mesmo tipo de incerteza das falhas de rede.
 *
 * Um erro que nem chegou a virar BaseErpError (C22) é ERROR, não
 * INDETERMINADO: `emitirNfe` só faz `return data` depois de `baseRequest`
 * resolver — não existe código pós-HTTP nele capaz de lançar. Um erro que
 * não é BaseErpError, então, só pode ter acontecido ANTES do fetch (ex.:
 * `getIntegrationEnv()` disparando por env var ausente) — provadamente
 * pré-rede, sem risco de duplicação. Tratar como INDETERMINADO travaria a
 * venda atrás da mensagem de reconciliação para sempre, por um motivo que
 * não tem nada a ver com o Base ERP ter processado algo. Se algum dia
 * `emitirNfe` ganhar código depois de `baseRequest` que possa lançar, esta
 * suposição deixa de valer e a classificação precisa ser revisada.
 */
const STATUS_AMBIGUOS = new Set([0, 409, 502, 503, 504]);

function classificarFalhaEmissao(err: unknown): 'ERROR' | 'INDETERMINADO' {
  if (err instanceof BaseErpError) {
    return STATUS_AMBIGUOS.has(err.status) ? 'INDETERMINADO' : 'ERROR';
  }
  return 'ERROR';
}

// ── Helpers ──────────────────────────────────────────────────────────────────

async function getAuditActor() {
  const reqHeaders = await headers();
  let currentUserId: string | null = null;
  let currentUserName: string = 'Sistema / Usuário';
  let currentUserEmail: string = 'usuario@tiinformatica.com.br';

  try {
    const session = await auth.api.getSession({ headers: reqHeaders });
    if (session?.user) {
      currentUserId = session.user.id;
      currentUserName = session.user.name || session.user.email;
      currentUserEmail = session.user.email;
    }
  } catch {
    // continua com fallback
  }

  const ipAddress =
    reqHeaders.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    reqHeaders.get('x-real-ip') ||
    '::1';
  const userAgent = reqHeaders.get('user-agent') || 'Browser';

  return { currentUserId, currentUserName, currentUserEmail, ipAddress, userAgent };
}

/**
 * Converte a exceção técnica em mensagem que o operador entende.
 * O erro original continua no log (§19: "Não ocultar o erro original").
 */
function mensagemDeErro(err: unknown): string {
  if (err instanceof BaseErpError) {
    if (err.status === 401) {
      return 'Credencial do Base ERP inválida. Verifique a API Key configurada.';
    }
    if (err.status === 422 || err.status === 400) {
      const detalhe =
        typeof err.body === 'object' && err.body !== null
          ? JSON.stringify(err.body)
          : String(err.body ?? '');
      return `O Base ERP recusou os dados da nota. Detalhe: ${detalhe}`;
    }
    if (err.isConflito) {
      return 'Já existe uma emissão em processamento para esta venda. Aguarde o retorno.';
    }
    return `Erro ao falar com o Base ERP (HTTP ${err.status}).`;
  }
  return err instanceof Error ? err.message : 'Erro desconhecido na operação.';
}

// ── Tipos de saída ───────────────────────────────────────────────────────────

export interface NotaFiscalRow {
  id: string;
  codigo: number;
  vendaNumero: number | null;
  clienteNome: string | null;
  status: StatusNfe;
  numero: string | null;
  serie: string | null;
  chaveAcesso: string | null;
  protocolo: string | null;
  valorTotal: string;
  danfeUrl: string | null;
  xmlUrl: string | null;
  erroMensagem: string | null;
  authorizedAt: Date | null;
  createdAt: Date;
}

/**
 * Marca a nota como NFE_REQUESTED e grava o log de auditoria.
 *
 * Chamada tanto no caminho normal (emissão acabou de ser aceita pelo Base
 * ERP agora) quanto no caminho de cura do C18 (a emissão já tinha sido
 * aceita numa tentativa anterior — só a gravação local do status é que
 * ficou pra trás e precisa ser refeita, sem chamar `emitirNfe` de novo).
 */
async function finalizarComoRequested(
  notaId: string,
  vendaId: string,
  baseSalesOrderId: string,
  externalReference: string,
  actor: Awaited<ReturnType<typeof getAuditActor>>,
  reconciliado: boolean,
): Promise<{ success: true; data: { notaId: string; status: StatusNfe } }> {
  await db
    .update(notasFiscais)
    .set({
      status: 'NFE_REQUESTED',
      requestedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(notasFiscais.id, notaId));

  await db.insert(auditLogs).values({
    tabela: 'notas_fiscais',
    registroId: notaId,
    acao: 'NFE_REQUESTED',
    dadosNovos: { vendaId, baseSalesOrderId, externalReference, reconciliado },
    userId: actor.currentUserId,
    userName: actor.currentUserName,
    userEmail: actor.currentUserEmail,
    ipAddress: actor.ipAddress,
    userAgent: actor.userAgent,
  });

  revalidatePath('/nfe');
  revalidatePath('/pre-venda');

  return {
    success: true,
    data: { notaId, status: 'NFE_REQUESTED' as StatusNfe },
  };
}

// ── Actions ──────────────────────────────────────────────────────────────────

/**
 * Emite a NF-e de uma venda.
 *
 * Fluxo: cria (ou reaproveita) o pedido no Base ERP → trava a operação de
 * emissão (C18) → grava ORDER_CREATED → dispara a emissão → grava
 * NFE_REQUESTED. O status final vem pelo webhook.
 *
 * NÃO mexe em estoque: a baixa já acontece quando a venda vira APROVADA.
 * Baixar aqui seria baixa dupla.
 */
export async function emitirNfeAction(vendaId: string): Promise<{
  success: boolean;
  error?: string;
  data?: { notaId: string; status: StatusNfe };
}> {
  const actor = await getAuditActor();

  try {
    const [venda] = await db
      .select()
      .from(vendas)
      .where(eq(vendas.id, vendaId))
      .limit(1);

    if (!venda) {
      return { success: false, error: 'Venda não encontrada.' };
    }

    if (venda.status === 'CANCELADA') {
      return { success: false, error: 'Venda cancelada não pode gerar NF-e.' };
    }

    if (venda.status === 'RASCUNHO' || venda.status === 'AGUARDANDO_APROVACAO') {
      return {
        success: false,
        error: 'Aprove a venda antes de emitir a NF-e.',
      };
    }

    // Já existe nota viva para esta venda?
    const [notaExistente] = await db
      .select()
      .from(notasFiscais)
      .where(and(eq(notasFiscais.vendaId, vendaId), eq(notasFiscais.ativo, true)))
      .orderBy(desc(notasFiscais.createdAt))
      .limit(1);

    if (
      notaExistente &&
      !podeTransicionar(notaExistente.status, 'NFE_REQUESTED')
    ) {
      return {
        success: false,
        error:
          `Esta venda já tem NF-e no status ${notaExistente.status}. ` +
          `Não é possível emitir outra.`,
      };
    }

    const externalReference = `VENDA-${String(venda.numero).padStart(6, '0')}`;

    // 1. Pedido no Base ERP (idempotente)
    const baseSalesOrderId = await criarPedidoVenda(vendaId);

    // 2. Trava a operação de emissão ANTES de tocar em notasFiscais (C18).
    //    Isto precisa acontecer antes do insert/update da nota: se refusarmos
    //    aqui, a nota não deve nem ser criada — só a chamada que de fato vai
    //    tentar emitir pode gravar o registro local.
    const emissao = await obterOuCriarIdempotencyKey(OPERACAO_EMISSAO, vendaId);

    if (emissao.status === 'PENDING' && !emissao.criadaAgora) {
      const idadeMs = Date.now() - emissao.criadaEm.getTime();
      if (idadeMs < LIMITE_PENDING_MS) {
        // Outra chamada já está com a linha em PENDING, criada há pouco —
        // concorrente, ou uma tentativa ainda em curso. Recusar é mais
        // seguro que arriscar uma segunda emissão no Base ERP: uma NF-e
        // duplicada exige cancelamento formal na SEFAZ, não é reversível aqui.
        return {
          success: false,
          error:
            'Já existe uma emissão em andamento para esta venda. Aguarde a conclusão antes de tentar novamente.',
        };
      }
      // C21: PENDING há mais de 15 minutos não é mais "em andamento" — é
      // órfã (uma tentativa que travou sem nunca gravar o resultado). A
      // mesma incerteza do C20 se aplica: não sabemos se o Base ERP
      // processou. Recusa, mas NUNCA reemite sozinha.
      return { success: false, error: MSG_RECONCILIAR_VIA_WEBHOOK };
    }

    if (emissao.status === 'INDETERMINADO') {
      // C20: uma tentativa anterior falhou de um jeito que não permite saber
      // se o Base ERP processou a emissão. Só o webhook resolve a dúvida.
      return { success: false, error: MSG_RECONCILIAR_VIA_WEBHOOK };
    }

    // 3. Cria/atualiza o registro local em ORDER_CREATED — só agora, com a
    //    trava da emissão garantida.
    let notaId: string;
    if (notaExistente) {
      notaId = notaExistente.id;
      await db
        .update(notasFiscais)
        .set({
          status: 'ORDER_CREATED',
          baseSalesOrderId,
          erroCodigo: null,
          erroMensagem: null,
          updatedAt: new Date(),
        })
        .where(eq(notasFiscais.id, notaId));
    } else {
      const [criada] = await db
        .insert(notasFiscais)
        .values({
          vendaId,
          vendaNumero: venda.numero,
          clienteId: venda.clienteId,
          clienteNome: venda.clienteNome,
          provider: 'BASE_ERP',
          modelo: '55',
          externalReference,
          baseSalesOrderId,
          status: 'ORDER_CREATED',
          valorTotal: venda.valorTotal,
          emitidoPorId: actor.currentUserId,
          emitidoPorNome: actor.currentUserName,
        })
        .returning();
      notaId = criada.id;
    }

    // 4. A trava já estava em SUCCESS: a emissão já foi aceita pelo Base ERP
    //    numa tentativa anterior (a gravação local de NFE_REQUESTED que
    //    falhou depois é exatamente o cenário do C18). Não chama `emitirNfe`
    //    de novo — só cura o status local.
    if (emissao.status === 'SUCCESS') {
      return finalizarComoRequested(
        notaId,
        vendaId,
        baseSalesOrderId,
        externalReference,
        actor,
        true,
      );
    }

    // 5. Só chega aqui com a linha recém-criada (1ª tentativa) ou uma linha
    //    anterior em ERROR (retry legítimo depois de falha definitiva). Só
    //    agora `emitirNfe` é chamado — no máximo uma vez por venda enquanto a
    //    trava não virar SUCCESS.
    let respostaEmissao: Awaited<ReturnType<typeof emitirNfe>>;
    try {
      respostaEmissao = await emitirNfe(baseSalesOrderId);
    } catch (err) {
      // Minor: se registrarResultado falhar aqui, isso NÃO pode substituir o
      // erro original (ex.: uma mensagem de validação 422 específica do Base
      // ERP) por um erro genérico de gravação. O erro que segue para o
      // operador é sempre `err`, nunca uma falha desta gravação de apoio.
      try {
        await registrarResultado(OPERACAO_EMISSAO, vendaId, {
          requestPayload: { type: '55' },
          responsePayload:
            err instanceof BaseErpError ? (err.body as object) : String(err),
          httpStatus: err instanceof BaseErpError ? err.status : 0,
          status: classificarFalhaEmissao(err),
        });
      } catch (erroGravacao) {
        console.error('[nfe] falha ao registrar resultado da emissão', {
          vendaId,
          erro:
            erroGravacao instanceof Error
              ? erroGravacao.message
              : String(erroGravacao),
        });
      }
      throw err;
    }

    await registrarResultado(OPERACAO_EMISSAO, vendaId, {
      requestPayload: { type: '55' },
      responsePayload: respostaEmissao,
      status: 'SUCCESS',
    });

    // 6. NFE_REQUESTED — e só. A autorização vem pelo webhook (§12).
    return finalizarComoRequested(
      notaId,
      vendaId,
      baseSalesOrderId,
      externalReference,
      actor,
      false,
    );
  } catch (err) {
    console.error('[nfe] falha ao emitir', {
      vendaId,
      erro: err instanceof Error ? err.message : String(err),
      status: err instanceof BaseErpError ? err.status : undefined,
    });
    return { success: false, error: mensagemDeErro(err) };
  }
}

/** Lista as notas para a tela /nfe. */
export async function listarNotasAction(): Promise<{
  success: boolean;
  error?: string;
  data?: NotaFiscalRow[];
}> {
  try {
    const rows = await db
      .select({
        id: notasFiscais.id,
        codigo: notasFiscais.codigo,
        vendaNumero: notasFiscais.vendaNumero,
        clienteNome: notasFiscais.clienteNome,
        status: notasFiscais.status,
        numero: notasFiscais.numero,
        serie: notasFiscais.serie,
        chaveAcesso: notasFiscais.chaveAcesso,
        protocolo: notasFiscais.protocolo,
        valorTotal: notasFiscais.valorTotal,
        danfeUrl: notasFiscais.danfeUrl,
        xmlUrl: notasFiscais.xmlUrl,
        erroMensagem: notasFiscais.erroMensagem,
        authorizedAt: notasFiscais.authorizedAt,
        createdAt: notasFiscais.createdAt,
      })
      .from(notasFiscais)
      .where(eq(notasFiscais.ativo, true))
      .orderBy(desc(notasFiscais.createdAt));

    return { success: true, data: rows };
  } catch (err) {
    console.error('[nfe] falha ao listar', err);
    return { success: false, error: 'Não foi possível carregar as notas.' };
  }
}

/**
 * Cancela uma NF-e autorizada.
 *
 * Só sai de NFE_AUTHORIZED (via `podeTransicionar`) — o único caminho para
 * NFE_CANCEL_REQUESTED no mapa de transições. O status gravado aqui é
 * SEMPRE NFE_CANCEL_REQUESTED, nunca NFE_CANCELLED: só o webhook confirma o
 * cancelamento definitivo (§12, §36.10, mesma regra que rege NFE_AUTHORIZED).
 *
 * C25 — por que esta action NÃO usa a trava de `integracao_requisicoes`
 * (obterOuCriarIdempotencyKey/registrarResultado) que `emitirNfeAction` usa
 * (C18): `invoiceCancel` é um PUT sobre um pedido que já existe, não um POST
 * que cria um novo documento fiscal, e a assinatura de `TRANSICOES_VALIDAS`
 * permite `NFE_CANCEL_REQUESTED → NFE_AUTHORIZED` (cancelamento rejeitado) —
 * uma trava de sucesso único por nota bloquearia essa segunda tentativa
 * LEGÍTIMA, o que é pior do que o risco que ela evitaria.
 *
 * C27 — CORREÇÃO: uma versão anterior deste comentário afirmava que a
 * máquina de estados por si só impede um reenvio duplicado ao Base ERP. Isso
 * é falso e foi corrigido em revisão. `podeTransicionar` só bloqueia a
 * segunda chamada DEPOIS que o `status` local já foi gravado como
 * NFE_CANCEL_REQUESTED — exatamente a escrita que o bloco C11b abaixo existe
 * para tratar quando ela falha. Se `cancelarNfe` for aceito pelo Base ERP e
 * o `UPDATE` local falhar em seguida, `nota.status` permanece NFE_AUTHORIZED
 * no banco; uma nova chamada desta action passa por `podeTransicionar` de
 * novo e reenvia `cancelarNfe` ao Base ERP pela segunda vez. Essa janela de
 * chamada duplicada é um RISCO RESIDUAL ACEITO, não protegido por esta
 * action — decisão registrada no relatório da Tarefa 7 (C25/C27), pendente
 * da verificação da Tarefa 9 sobre como o Base ERP reage a um
 * `invoiceCancel` repetido para o mesmo pedido. O que esta action garante é
 * apenas que a falha NUNCA fica silenciosa: o erro em C11b sempre nomeia o
 * pedido do Base ERP para que o operador saiba que o cancelamento pode já
 * estar em curso lá fora, mesmo que a proteção completa contra duplicidade
 * ainda não exista.
 */
export async function cancelarNfeAction(
  notaId: string,
  motivo: string,
): Promise<{ success: boolean; error?: string }> {
  const actor = await getAuditActor();

  try {
    if (motivo.trim().length < 15) {
      return {
        success: false,
        error: 'O motivo do cancelamento precisa ter pelo menos 15 caracteres.',
      };
    }

    const [nota] = await db
      .select()
      .from(notasFiscais)
      .where(eq(notasFiscais.id, notaId))
      .limit(1);

    if (!nota) {
      return { success: false, error: 'Nota fiscal não encontrada.' };
    }

    if (!podeTransicionar(nota.status, 'NFE_CANCEL_REQUESTED')) {
      return {
        success: false,
        error: `Nota no status ${nota.status} não pode ser cancelada.`,
      };
    }

    if (!nota.baseSalesOrderId) {
      return {
        success: false,
        error: 'Nota sem pedido vinculado no Base ERP.',
      };
    }

    await cancelarNfe(nota.baseSalesOrderId, motivo);

    // C11b: a partir daqui o Base ERP já aceitou o cancelamento. As duas
    // gravações locais abaixo são separadas de propósito (reviewer round 1,
    // Minor #2): uma falha no UPDATE do status e uma falha no INSERT da
    // auditoria são situações DIFERENTES para o operador — a primeira deixa
    // o status incerto, a segunda não. Um catch único que tratasse as duas
    // como "verifique manualmente, o cancelamento pode não ter sido gravado"
    // mandaria o operador reconciliar um status que na verdade já está
    // correto, e esconderia que só a auditoria ficou faltando.
    try {
      await db
        .update(notasFiscais)
        .set({
          status: 'NFE_CANCEL_REQUESTED',
          motivoCancelamento: motivo.trim(),
          updatedAt: new Date(),
        })
        .where(eq(notasFiscais.id, notaId));
    } catch (erroStatus) {
      throw new Error(
        `O cancelamento da nota ${notaId} (pedido Base ERP ${nota.baseSalesOrderId}) ` +
          `foi aceito pelo Base ERP, mas não foi possível gravar o novo status no banco ` +
          `local. Verifique manualmente o registro antes de tentar de novo — reenviar o ` +
          `cancelamento pode ser rejeitado pelo Base ERP como duplicado. Erro original: ` +
          `${erroStatus instanceof Error ? erroStatus.message : String(erroStatus)}`,
      );
    }

    try {
      await db.insert(auditLogs).values({
        tabela: 'notas_fiscais',
        registroId: notaId,
        acao: 'NFE_CANCEL_REQUESTED',
        dadosAntigos: { status: nota.status },
        dadosNovos: { status: 'NFE_CANCEL_REQUESTED', motivo: motivo.trim() },
        userId: actor.currentUserId,
        userName: actor.currentUserName,
        userEmail: actor.currentUserEmail,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });
    } catch (erroAuditoria) {
      throw new Error(
        `O cancelamento da nota ${notaId} (pedido Base ERP ${nota.baseSalesOrderId}) foi ` +
          `aceito pelo Base ERP e o status já foi gravado como NFE_CANCEL_REQUESTED — NÃO ` +
          `repita o cancelamento. Só o registro de auditoria (§21/§32) não pôde ser ` +
          `gravado; registre o evento manualmente na auditoria. Erro original: ` +
          `${erroAuditoria instanceof Error ? erroAuditoria.message : String(erroAuditoria)}`,
      );
    }

    revalidatePath('/nfe');
    return { success: true };
  } catch (err) {
    console.error('[nfe] falha ao cancelar', { notaId, erro: String(err) });
    return { success: false, error: mensagemDeErro(err) };
  }
}

/**
 * Reemite uma nota que deu erro.
 *
 * Exige status NFE_ERROR — é uma ação explícita do operador depois de
 * corrigir o cadastro fiscal (§20 proíbe retry cego de emissão). O check de
 * status é redundante com `podeTransicionar` de propósito: NFE_ERROR não é
 * o único estado de onde `podeTransicionar(_, 'NFE_REQUESTED')` é verdadeiro
 * — ORDER_CREATED também é, mas esse é o caminho de PRIMEIRA emissão
 * (`emitirNfeAction`, que chama o endpoint `/invoice`), não de reemissão
 * (que chama `/invoiceReissue`, um endpoint diferente para um documento que
 * já existe). O check explícito de NFE_ERROR garante que só o caso certo
 * chega em `reemitirNfe`; `podeTransicionar` continua sendo a validação de
 * domínio (constraint global: toda mudança de status passa por ele).
 *
 * C25 — mesma decisão de `cancelarNfeAction`: sem trava de
 * `integracao_requisicoes`. `invoiceReissue` é um PUT sobre um pedido
 * existente, e `NFE_ERROR → NFE_REQUESTED` pode legitimamente se repetir
 * (uma segunda reemissão depois de corrigir o cadastro de novo) — uma trava
 * de sucesso único por nota bloquearia esse caso válido.
 *
 * C27 — CORREÇÃO: uma versão anterior deste comentário afirmava que a
 * máquina de estados "uma vez gravado NFE_REQUESTED" já impede reenvio.
 * Isso é falso: `podeTransicionar` só bloqueia a PRÓXIMA chamada depois que
 * o `UPDATE` de status abaixo tiver sucesso. Se `reemitirNfe` for aceito
 * pelo Base ERP e esse `UPDATE` falhar, `nota.status` continua NFE_ERROR no
 * banco, e uma nova chamada volta a passar pela checagem e reenvia
 * `reemitirNfe` ao Base ERP. Esta é uma janela de chamada duplicada
 * RESIDUAL E ACEITA (mesma decisão de `cancelarNfeAction`, registrada no
 * relatório da Tarefa 7 sob C25/C27), pendente da verificação da Tarefa 9
 * sobre como o Base ERP reage a um `invoiceReissue` repetido. O bloco C11b
 * abaixo garante apenas que a falha nunca fica silenciosa.
 */
export async function reemitirNfeAction(
  notaId: string,
): Promise<{ success: boolean; error?: string }> {
  const actor = await getAuditActor();

  try {
    const [nota] = await db
      .select()
      .from(notasFiscais)
      .where(eq(notasFiscais.id, notaId))
      .limit(1);

    if (!nota) {
      return { success: false, error: 'Nota fiscal não encontrada.' };
    }

    if (nota.status !== 'NFE_ERROR') {
      return {
        success: false,
        error:
          `Reemissão só vale para nota com erro. ` +
          `Esta está em ${nota.status}.`,
      };
    }

    if (!podeTransicionar(nota.status, 'NFE_REQUESTED')) {
      return {
        success: false,
        error: `Nota no status ${nota.status} não pode ser reemitida.`,
      };
    }

    if (!nota.baseSalesOrderId) {
      return {
        success: false,
        error: 'Nota sem pedido vinculado no Base ERP.',
      };
    }

    await reemitirNfe(nota.baseSalesOrderId);

    // C11b: mesma separação de `cancelarNfeAction` (reviewer round 1, Minor
    // #2) — falha no UPDATE do status vs. falha no INSERT da auditoria são
    // situações diferentes para o operador, e merecem mensagens diferentes.
    try {
      await db
        .update(notasFiscais)
        .set({
          status: 'NFE_REQUESTED',
          erroCodigo: null,
          erroMensagem: null,
          requestedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(notasFiscais.id, notaId));
    } catch (erroStatus) {
      throw new Error(
        `A reemissão da nota ${notaId} (pedido Base ERP ${nota.baseSalesOrderId}) ` +
          `foi aceita pelo Base ERP, mas não foi possível gravar o novo status no banco ` +
          `local. Verifique manualmente o registro antes de tentar de novo. Erro original: ` +
          `${erroStatus instanceof Error ? erroStatus.message : String(erroStatus)}`,
      );
    }

    try {
      await db.insert(auditLogs).values({
        tabela: 'notas_fiscais',
        registroId: notaId,
        acao: 'NFE_REISSUE_REQUESTED',
        dadosAntigos: { status: 'NFE_ERROR', erro: nota.erroMensagem },
        dadosNovos: { status: 'NFE_REQUESTED' },
        userId: actor.currentUserId,
        userName: actor.currentUserName,
        userEmail: actor.currentUserEmail,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });
    } catch (erroAuditoria) {
      throw new Error(
        `A reemissão da nota ${notaId} (pedido Base ERP ${nota.baseSalesOrderId}) foi ` +
          `aceita pelo Base ERP e o status já foi gravado como NFE_REQUESTED — NÃO repita ` +
          `a reemissão. Só o registro de auditoria (§21/§32) não pôde ser gravado; ` +
          `registre o evento manualmente na auditoria. Erro original: ` +
          `${erroAuditoria instanceof Error ? erroAuditoria.message : String(erroAuditoria)}`,
      );
    }

    revalidatePath('/nfe');
    return { success: true };
  } catch (err) {
    console.error('[nfe] falha ao reemitir', { notaId, erro: String(err) });
    return { success: false, error: mensagemDeErro(err) };
  }
}
