'use server';

import { db } from '@/lib/db/client';
import { alertasContratosLicenciamento } from '@/db/schema/alertas-licenciamento';
import { vendas } from '@/db/schema/vendas';
import { produtos } from '@/db/schema/produtos';
import { auditLogs } from '@/db/schema/audit-logs';
import { auth } from '@/lib/auth/server';
import { headers } from 'next/headers';
import { eq, desc, asc } from 'drizzle-orm';
import type {
  ContratoLicencaRow,
  ContratoLicencaFormData,
  ContratoLicencaStatus,
} from '@/components/contratos-licenca/types';

// ── Helper de Auditoria ──────────────────────────────────────────────────────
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
    // fallback
  }

  const ipAddress =
    reqHeaders.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    reqHeaders.get('x-real-ip') ||
    '::1';
  const userAgent = reqHeaders.get('user-agent') || 'Browser';

  return { currentUserId, currentUserName, currentUserEmail, ipAddress, userAgent };
}

/**
 * Lista todos os contratos de licenciamento ordenados por data de vencimento
 */
export async function getContratosLicencaAction(): Promise<{
  success: boolean;
  data: ContratoLicencaRow[];
  error?: string;
}> {
  try {
    const rows = await db
      .select({
        id: alertasContratosLicenciamento.id,
        codigo: alertasContratosLicenciamento.codigo,
        vendaId: alertasContratosLicenciamento.vendaId,
        vendaNumero: vendas.numero,
        vendaItemId: alertasContratosLicenciamento.vendaItemId,
        clienteId: alertasContratosLicenciamento.clienteId,
        clienteNome: alertasContratosLicenciamento.clienteNome,
        produtoId: alertasContratosLicenciamento.produtoId,
        produtoCodigo: produtos.codigo,
        produtoDescricao: alertasContratosLicenciamento.produtoDescricao,
        quantidade: alertasContratosLicenciamento.quantidade,
        prazoLicencaValor: alertasContratosLicenciamento.prazoLicencaValor,
        prazoLicencaUnidade: alertasContratosLicenciamento.prazoLicencaUnidade,
        dataInicio: alertasContratosLicenciamento.dataInicio,
        dataVencimento: alertasContratosLicenciamento.dataVencimento,
        status: alertasContratosLicenciamento.status,
        observacoes: alertasContratosLicenciamento.observacoes,
        createdAt: alertasContratosLicenciamento.createdAt,
        updatedAt: alertasContratosLicenciamento.updatedAt,
      })
      .from(alertasContratosLicenciamento)
      .leftJoin(vendas, eq(alertasContratosLicenciamento.vendaId, vendas.id))
      .leftJoin(produtos, eq(alertasContratosLicenciamento.produtoId, produtos.id))
      .orderBy(asc(alertasContratosLicenciamento.dataVencimento));

    const formattedData: ContratoLicencaRow[] = rows.map((r) => ({
      ...r,
      prazoLicencaUnidade: r.prazoLicencaUnidade as 'DIAS' | 'MESES' | null,
      status: r.status as ContratoLicencaStatus,
    }));

    return {
      success: true,
      data: formattedData,
    };
  } catch (err: unknown) {
    console.error('[getContratosLicencaAction] Erro:', err);
    return {
      success: false,
      data: [],
      error: err instanceof Error ? err.message : 'Erro ao consultar contratos de licença.',
    };
  }
}

/**
 * Atualiza um contrato de licença (datas, status e observações)
 */
export async function updateContratoLicencaAction(
  id: string,
  formData: ContratoLicencaFormData
): Promise<{ success: boolean; error?: string }> {
  try {
    const actor = await getAuditActor();

    const [existing] = await db
      .select()
      .from(alertasContratosLicenciamento)
      .where(eq(alertasContratosLicenciamento.id, id))
      .limit(1);

    if (!existing) {
      return { success: false, error: 'Contrato de licença não encontrado.' };
    }

    await db.transaction(async (tx) => {
      await tx
        .update(alertasContratosLicenciamento)
        .set({
          dataInicio: formData.dataInicio,
          dataVencimento: formData.dataVencimento,
          status: formData.status,
          observacoes: formData.observacoes?.trim() || null,
          updatedAt: new Date(),
        })
        .where(eq(alertasContratosLicenciamento.id, id));

      await tx.insert(auditLogs).values({
        tabela: 'alertas_contratos_licenciamento',
        registroId: id,
        acao: 'UPDATE',
        dadosAntigos: existing,
        dadosNovos: { ...formData },
        userId: actor.currentUserId,
        userName: actor.currentUserName,
        userEmail: actor.currentUserEmail,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });
    });

    return { success: true };
  } catch (err: unknown) {
    console.error('[updateContratoLicencaAction] Erro:', err);
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Erro ao atualizar contrato de licença.',
    };
  }
}

/**
 * Atualiza rapidamente o status de um contrato de licença
 */
export async function updateStatusContratoLicencaAction(
  id: string,
  status: ContratoLicencaStatus
): Promise<{ success: boolean; error?: string }> {
  try {
    const actor = await getAuditActor();

    const [existing] = await db
      .select()
      .from(alertasContratosLicenciamento)
      .where(eq(alertasContratosLicenciamento.id, id))
      .limit(1);

    if (!existing) {
      return { success: false, error: 'Contrato de licença não encontrado.' };
    }

    await db.transaction(async (tx) => {
      await tx
        .update(alertasContratosLicenciamento)
        .set({
          status,
          updatedAt: new Date(),
        })
        .where(eq(alertasContratosLicenciamento.id, id));

      await tx.insert(auditLogs).values({
        tabela: 'alertas_contratos_licenciamento',
        registroId: id,
        acao: 'UPDATE',
        dadosAntigos: { status: existing.status },
        dadosNovos: { status },
        camposAlterados: ['status'],
        userId: actor.currentUserId,
        userName: actor.currentUserName,
        userEmail: actor.currentUserEmail,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });
    });

    return { success: true };
  } catch (err: unknown) {
    console.error('[updateStatusContratoLicencaAction] Erro:', err);
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Erro ao alterar status do contrato.',
    };
  }
}
