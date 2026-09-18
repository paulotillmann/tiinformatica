'use server';

import { db } from '@/lib/db/client';
import { notasFiscais, type StatusNfe } from '@/db/schema/notas-fiscais';
import { vendas } from '@/db/schema/vendas';
import { auditLogs } from '@/db/schema/audit-logs';
import { auth } from '@/lib/auth/server';
import { headers } from 'next/headers';
import { eq, desc, and, inArray } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import {
  criarPedidoVenda,
  obterOuCriarIdempotencyKey,
  registrarResultado,
  adquirirTravaParaRetry,
  idUtilizavel,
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

const MSG_SEM_SESSAO =
  'Sua sessão não é válida ou expirou. Entre de novo para executar operações fiscais.';

export interface AtorFiscal {
  currentUserId: string;
  currentUserName: string;
  currentUserEmail: string;
  ipAddress: string;
  userAgent: string;
}

/**
 * I-2 — valida a sessão de VERDADE antes de qualquer operação fiscal.
 *
 * O único portão que existia era `middleware.ts` usando `getSessionCookie`, e
 * a documentação da Better-Auth é explícita sobre o que ele faz: "only checks
 * for the existence of a session cookie; it does not validate it… anyone can
 * manually create a cookie to bypass it. You must always validate the session
 * on your server for any protected actions." Na prática: um cookie forjado com
 * o nome certo emitia e cancelava NF-e, e a auditoria registrava
 * "Sistema / Usuário".
 *
 * Por isso o ator agora vem SEMPRE da sessão validada — não existe mais
 * fallback anônimo. Uma falha ao consultar a sessão é recusa, não degradação:
 * um documento fiscal irreversível não pode ser emitido por alguém que o
 * sistema não conseguiu identificar. Server Actions nunca lançam para a UI
 * (§19): o retorno é o mesmo `{ success: false, error }` do resto do
 * repositório.
 *
 * Escopo: só as actions deste arquivo. O padrão herdado de
 * `app/actions/vendas.ts` continua como está — fora do escopo desta onda.
 */
async function exigirSessao(): Promise<
  { ok: true; actor: AtorFiscal } | { ok: false; error: string }
> {
  const reqHeaders = await headers();

  let sessao: Awaited<ReturnType<typeof auth.api.getSession>> = null;
  try {
    sessao = await auth.api.getSession({ headers: reqHeaders });
  } catch (err) {
    console.error('[nfe] falha ao validar a sessão', {
      erro: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, error: MSG_SEM_SESSAO };
  }

  if (!sessao?.user) {
    return { ok: false, error: MSG_SEM_SESSAO };
  }

  return {
    ok: true,
    actor: {
      currentUserId: sessao.user.id,
      currentUserName: sessao.user.name || sessao.user.email,
      currentUserEmail: sessao.user.email,
      ipAddress:
        reqHeaders.get('x-forwarded-for')?.split(',')[0]?.trim() ||
        reqHeaders.get('x-real-ip') ||
        '::1',
      userAgent: reqHeaders.get('user-agent') || 'Browser',
    },
  };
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
 * I-6/C-2 — os únicos estados de onde esta action pode escrever NFE_REQUESTED.
 *
 * NFE_ERROR NÃO está aqui, de propósito, e é isso que mantém o I-6 coerente
 * com o C-2 em vez de duas guardas que se contradizem: depois do C-2, esta
 * action SEMPRE passa a nota por ORDER_CREATED antes de chegar em
 * `finalizarComoRequested` — quem sai de NFE_ERROR é a reemissão
 * (`reemitirNfeAction`, endpoint `/invoiceReissue`), não a emissão. Aceitar
 * NFE_ERROR aqui só serviria para reabrir exatamente a regressão que o I-6
 * existe para fechar: um `INVOICE_NFE_ERROR` que chegasse pelo webhook no meio
 * do caminho seria sobrescrito por um NFE_REQUESTED atrasado.
 *
 * DRAFT fica na lista por coerência com a máquina de estados, embora hoje seja
 * inalcançável: `podeTransicionar('DRAFT', 'NFE_REQUESTED')` é falso e a nota
 * é barrada antes, no início da action.
 */
const STATUS_QUE_PODEM_VIRAR_REQUESTED: StatusNfe[] = ['ORDER_CREATED', 'DRAFT'];

/**
 * Marca a nota como NFE_REQUESTED e grava o log de auditoria.
 *
 * Chamada tanto no caminho normal (emissão acabou de ser aceita pelo Base
 * ERP agora) quanto no caminho de cura do C18 (a emissão já tinha sido
 * aceita numa tentativa anterior — só a gravação local do status é que
 * ficou pra trás e precisa ser refeita, sem chamar `emitirNfe` de novo).
 *
 * I-6 — a escrita do status é CONDICIONADA ao estado atual. Era segura
 * enquanto só esta action escrevia em `notas_fiscais`; com o webhook no ar
 * (que, desde o C-1, finalmente roda), um `INVOICE_NFE_CREATED`/`AUTHORIZED`
 * que chegasse entre o retorno de `emitirNfe` e este UPDATE REGREDIA a nota
 * (NFE_PROCESSING/NFE_AUTHORIZED → NFE_REQUESTED) mantendo
 * `chaveAcesso`/`protocolo`/`authorizedAt` já gravados: uma nota autorizada
 * exibida como "Solicitada".
 *
 * Quando a guarda bloqueia, isto NÃO é erro: significa que o webhook chegou
 * primeiro e a verdade dele é mais nova que a nossa. A action devolve sucesso
 * (a emissão foi mesmo aceita) com o status REAL, nunca com um NFE_REQUESTED
 * inventado, e a auditoria registra que a regressão foi evitada.
 */
async function finalizarComoRequested(
  notaId: string,
  vendaId: string,
  baseSalesOrderId: string,
  externalReference: string,
  actor: AtorFiscal,
  reconciliado: boolean,
  baseInvoiceId: string | null,
): Promise<{ success: true; data: { notaId: string; status: StatusNfe } }> {
  // I-7: `base_invoice_id` é IDENTIFICADOR, não estado — gravá-lo não regride
  // nada, então sai fora da guarda de transição para não se perder quando o
  // webhook chega antes. A coluna já existe no schema (db/schema/notas-fiscais.ts),
  // logo isto não pede migration.
  if (baseInvoiceId) {
    await db
      .update(notasFiscais)
      .set({ baseInvoiceId, updatedAt: new Date() })
      .where(eq(notasFiscais.id, notaId));
  }

  const atualizadas = await db
    .update(notasFiscais)
    .set({
      status: 'NFE_REQUESTED',
      requestedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(notasFiscais.id, notaId),
        inArray(notasFiscais.status, STATUS_QUE_PODEM_VIRAR_REQUESTED),
      ),
    )
    .returning({ id: notasFiscais.id, status: notasFiscais.status });

  const regressaoEvitada = atualizadas.length === 0;
  let statusFinal: StatusNfe = 'NFE_REQUESTED';

  if (regressaoEvitada) {
    const [atual] = await db
      .select({ status: notasFiscais.status })
      .from(notasFiscais)
      .where(eq(notasFiscais.id, notaId))
      .limit(1);
    if (atual?.status) statusFinal = atual.status;
  }

  await db.insert(auditLogs).values({
    tabela: 'notas_fiscais',
    registroId: notaId,
    acao: 'NFE_REQUESTED',
    dadosNovos: {
      vendaId,
      baseSalesOrderId,
      baseInvoiceId,
      externalReference,
      reconciliado,
      statusFinal,
      regressaoEvitada,
    },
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
    data: { notaId, status: statusFinal },
  };
}

/**
 * Deixa a nota local da venda em ORDER_CREATED e devolve o id dela, criando o
 * registro na primeira emissão.
 *
 * Extraído do corpo de `emitirNfeAction` na correção do C-2: esta escrita
 * precisa acontecer em DOIS pontos diferentes do fluxo (ramo de cura e ramo de
 * emissão nova), e os dois só podem ser alcançados DEPOIS que a trava foi
 * resolvida — porque é aqui que `erroCodigo`/`erroMensagem` da rejeição
 * anterior da SEFAZ são apagados. Limpar esse texto antes de saber se uma
 * emissão nova vai mesmo sair destrói a única informação que o operador tem
 * para corrigir o cadastro.
 */
async function garantirNotaEmOrderCreated(
  notaExistente: { id: string } | undefined,
  venda: {
    numero: number;
    clienteId: string | null;
    clienteNome: string | null;
    valorTotal: string;
  },
  vendaId: string,
  baseSalesOrderId: string,
  externalReference: string,
  actor: AtorFiscal,
): Promise<string> {
  if (notaExistente) {
    await db
      .update(notasFiscais)
      .set({
        status: 'ORDER_CREATED',
        baseSalesOrderId,
        erroCodigo: null,
        erroMensagem: null,
        updatedAt: new Date(),
      })
      .where(eq(notasFiscais.id, notaExistente.id));
    return notaExistente.id;
  }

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

  return criada.id;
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
  // I-2: antes de qualquer leitura ou chamada remota.
  const sessao = await exigirSessao();
  if (!sessao.ok) {
    return { success: false, error: sessao.error };
  }
  const actor = sessao.actor;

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
      // C-3: numa linha readquirida para o retry, `criadaEm` é da PRIMEIRA
      // tentativa (podendo ser de horas atrás) e `atualizadaEm` é o instante
      // da aquisição. A idade que interessa é a da TENTATIVA em curso, senão
      // um retry recém-adquirido seria classificado como órfã (C21) na hora.
      const inicioDaTentativa = emissao.atualizadaEm ?? emissao.criadaEm;
      const idadeMs = Date.now() - inicioDaTentativa.getTime();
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

    // 3. A trava já estava em SUCCESS: a emissão já foi aceita pelo Base ERP
    //    numa tentativa anterior.
    //
    //    C-2 — a premissa do ramo de cura ("a emissão deu certo e só a escrita
    //    local ficou para trás") vale com a nota parada em ORDER_CREATED/DRAFT
    //    e é FALSA quando ela já passou por NFE_REQUESTED → NFE_ERROR: aí a
    //    SEFAZ REJEITOU, e curar o status para NFE_REQUESTED apagava o motivo
    //    da rejeição, dizia ao operador que a nota tinha sido enviada (sem
    //    nenhuma chamada ao Base ERP) e deixava a nota num beco sem saída —
    //    `reemitirNfeAction` exige NFE_ERROR e recusava, `emitirNfeAction`
    //    recusava (NFE_REQUESTED → NFE_REQUESTED é inválido), e só SQL na mão
    //    tirava a nota de lá. Rejeição da SEFAZ não é borda: é o estado normal
    //    depois de um cadastro fiscal errado.
    //
    //    A recusa vem ANTES de qualquer escrita em `notas_fiscais` — é o que
    //    preserva `erroCodigo`/`erroMensagem` na tela.
    if (emissao.status === 'SUCCESS') {
      if (
        notaExistente &&
        !STATUS_QUE_PODEM_VIRAR_REQUESTED.includes(notaExistente.status)
      ) {
        return {
          success: false,
          error:
            `A emissão desta venda já foi aceita pelo Base ERP e a nota está em ` +
            `${notaExistente.status}. Emitir de novo criaria uma segunda NF-e. ` +
            `Para mandar uma nova tentativa depois de corrigir o cadastro, use ` +
            `"Reemitir" na tela de Emissão NF-e.`,
        };
      }

      const notaIdCura = await garantirNotaEmOrderCreated(
        notaExistente,
        venda,
        vendaId,
        baseSalesOrderId,
        externalReference,
        actor,
      );

      // I-7: no ramo de cura o id da nota remota está no response já gravado
      // na trava — é a única fonte que temos aqui, e é a mesma emissão.
      return finalizarComoRequested(
        notaIdCura,
        vendaId,
        baseSalesOrderId,
        externalReference,
        actor,
        true,
        idUtilizavel((emissao.responseAnterior as { id?: unknown } | null)?.id),
      );
    }

    // 4. C-3 — retry sobre uma trava em ERROR precisa ADQUIRIR a linha antes
    //    da chamada remota. Sem isto, a linha continuava dizendo ERROR durante
    //    toda a chamada (até ~90s com os 3 retries do client) — e ERROR é
    //    exatamente o estado que autoriza um novo retry. Bastava
    //    `registrarResultado(SUCCESS)` falhar por um erro transitório de banco
    //    para o operador clicar de novo, passar direto e mandar uma SEGUNDA
    //    NF-e para a SEFAZ (vetor sequencial, sem concorrência nenhuma). Dois
    //    cliques simultâneos passavam os dois.
    //
    //    Também vem antes de escrever na nota: se a aquisição perder, nada é
    //    limpo e a mensagem de rejeição continua na tela.
    if (emissao.status === 'ERROR') {
      const adquirida = await adquirirTravaParaRetry(OPERACAO_EMISSAO, vendaId);
      if (!adquirida) {
        return {
          success: false,
          error:
            'Outra tentativa de emissão desta venda começou agora mesmo. ' +
            'Aguarde a conclusão antes de tentar de novo.',
        };
      }
    }

    // 5. Cria/atualiza o registro local em ORDER_CREATED — só agora, com a
    //    trava da emissão garantida E com a certeza de que uma emissão nova
    //    vai mesmo sair (é o que autoriza limpar o erro anterior).
    const notaId = await garantirNotaEmOrderCreated(
      notaExistente,
      venda,
      vendaId,
      baseSalesOrderId,
      externalReference,
      actor,
    );

    // 6. Só chega aqui com a linha recém-criada (1ª tentativa) ou uma linha
    //    anterior em ERROR já readquirida para PENDING (retry legítimo depois
    //    de falha definitiva). Só agora `emitirNfe` é chamado — no máximo uma
    //    vez por venda enquanto a trava não virar SUCCESS.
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

    // 7. NFE_REQUESTED — e só. A autorização vem pelo webhook (§12).
    //    I-7: `base_invoice_id` é um dos ids que a spec (§8) manda manter, e a
    //    resposta da emissão era descartada depois de virar só
    //    `responsePayload`. A guarda de id é `idUtilizavel` — a MESMA que
    //    `createSalesOrder` usa desde o C15, e não uma segunda escrita à parte.
    return finalizarComoRequested(
      notaId,
      vendaId,
      baseSalesOrderId,
      externalReference,
      actor,
      false,
      idUtilizavel(respostaEmissao?.id),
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

/**
 * Lista as notas para a tela /nfe.
 *
 * I-2 — também exige sessão válida, embora seja leitura. Duas razões: (1) o
 * que ela devolve é dado fiscal — chave de acesso, protocolo, valor e nome do
 * cliente de todas as notas da empresa —, não um catálogo público; (2) sendo
 * Server Action, ela é invocável por HTTP direto, e o único portão que existia
 * era o cookie não validado do middleware. O custo é zero: o único chamador
 * (app/(app)/nfe/page.tsx) já roda dentro da área autenticada, e a tela já
 * sabe distinguir "erro ao carregar" de "nenhuma nota" (C29).
 */
export async function listarNotasAction(): Promise<{
  success: boolean;
  error?: string;
  data?: NotaFiscalRow[];
}> {
  const sessao = await exigirSessao();
  if (!sessao.ok) {
    return { success: false, error: sessao.error };
  }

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
  // I-2: cancelar NF-e é operação fiscal irreversível — sessão validada antes
  // de qualquer coisa.
  const sessao = await exigirSessao();
  if (!sessao.ok) {
    return { success: false, error: sessao.error };
  }
  const actor = sessao.actor;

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
  // I-2: reemitir manda um novo documento para a SEFAZ — sessão validada
  // antes de qualquer coisa.
  const sessao = await exigirSessao();
  if (!sessao.ok) {
    return { success: false, error: sessao.error };
  }
  const actor = sessao.actor;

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
