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
import { emitirNfe, podeTransicionar } from '@/lib/integrations/base-erp/invoices';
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
  return err instanceof Error ? err.message : 'Erro desconhecido na emissão.';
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
      // Outra chamada já está com a linha em PENDING — concorrente ou uma
      // tentativa anterior que não terminou de gravar o resultado. Recusar é
      // mais seguro que arriscar uma segunda emissão no Base ERP: uma NF-e
      // duplicada exige cancelamento formal na SEFAZ, não é reversível aqui.
      return {
        success: false,
        error:
          'Já existe uma emissão em andamento para esta venda. Aguarde a conclusão antes de tentar novamente.',
      };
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
      await registrarResultado(OPERACAO_EMISSAO, vendaId, {
        requestPayload: { type: '55' },
        responsePayload:
          err instanceof BaseErpError ? (err.body as object) : String(err),
        httpStatus: err instanceof BaseErpError ? err.status : 0,
        status: 'ERROR',
      });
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
