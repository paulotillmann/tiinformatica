'use server';

import { db } from '@/lib/db/client';
import { notasFiscais, type StatusNfe } from '@/db/schema/notas-fiscais';
import { vendas } from '@/db/schema/vendas';
import { auditLogs } from '@/db/schema/audit-logs';
import { auth } from '@/lib/auth/server';
import { headers } from 'next/headers';
import { eq, desc, and } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { criarPedidoVenda } from '@/lib/integrations/base-erp/sales-orders';
import { emitirNfe, podeTransicionar } from '@/lib/integrations/base-erp/invoices';
import { BaseErpError } from '@/lib/integrations/base-erp/client';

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

// ── Actions ──────────────────────────────────────────────────────────────────

/**
 * Emite a NF-e de uma venda.
 *
 * Fluxo: cria (ou reaproveita) o pedido no Base ERP → grava ORDER_CREATED →
 * dispara a emissão → grava NFE_REQUESTED. O status final vem pelo webhook.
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

    // 2. Cria/atualiza o registro local em ORDER_CREATED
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

    // 3. Solicita a emissão
    await emitirNfe(baseSalesOrderId);

    // 4. NFE_REQUESTED — e só. A autorização vem pelo webhook (§12).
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
      dadosNovos: { vendaId, baseSalesOrderId, externalReference },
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
