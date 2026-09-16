'use server';

import { db } from '@/lib/db/client';
import { vendedores, type Vendedor, type NewVendedor } from '@/db/schema/vendedores';
import { vendas } from '@/db/schema/vendas';
import { auditLogs } from '@/db/schema/audit-logs';
import { auth } from '@/lib/auth/server';
import { headers } from 'next/headers';
import { eq, desc, asc, and, sql, gte, lte } from 'drizzle-orm';

/**
 * Obtém o usuário da sessão atual e cabeçalhos para trilha de auditoria
 */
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
    // continua com fallback se não autenticado
  }

  const ipAddress =
    reqHeaders.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    reqHeaders.get('x-real-ip') ||
    '::1';
  const userAgent = reqHeaders.get('user-agent') || 'Browser';

  return { currentUserId, currentUserName, currentUserEmail, ipAddress, userAgent };
}

export interface VendedorMetrics {
  total: number;
  ativos: number;
  inativos: number;
  totalVendasMes: number;
  totalComissoesMes: number;
}

export interface VendedorListItem extends Vendedor {
  salesMonth: number;
  salesCount: number;
  commissionMonth: number;
}

export interface VendedoresResponse {
  success: boolean;
  data: VendedorListItem[];
  metrics: VendedorMetrics;
  error?: string;
}

/**
 * Consulta todos os vendedores com métricas de vendas do mês atual
 */
export async function getVendedoresAction(): Promise<VendedoresResponse> {
  try {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);

    const [vendedoresList, monthSales] = await Promise.all([
      db
        .select()
        .from(vendedores)
        .orderBy(asc(vendedores.nome)),
      db
        .select({
          vendedorId: vendas.vendedorId,
          valorTotal: vendas.valorTotal,
        })
        .from(vendas)
        .where(
          and(
            eq(vendas.ativo, true),
            sql`${vendas.status} != 'CANCELADA'`,
            gte(vendas.dataEmissao, startOfMonth),
            lte(vendas.dataEmissao, endOfMonth),
          ),
        ),
    ]);

    // Mapear vendas por vendedor
    const salesBySeller = new Map<string, { total: number; count: number }>();
    monthSales.forEach((v) => {
      if (v.vendedorId) {
        const curr = salesBySeller.get(v.vendedorId) || { total: 0, count: 0 };
        curr.total += parseFloat(v.valorTotal || '0');
        curr.count += 1;
        salesBySeller.set(v.vendedorId, curr);
      }
    });

    let totalVendasMes = 0;
    let totalComissoesMes = 0;
    let ativos = 0;
    let inativos = 0;

    const data: VendedorListItem[] = vendedoresList.map((v) => {
      if (v.ativo) ativos++;
      else inativos++;

      const sellerSales = salesBySeller.get(v.id) || { total: 0, count: 0 };
      const commissionRate = parseFloat(v.comissaoPercentual || '0') / 100;
      const commissionMonth = sellerSales.total * (commissionRate > 0 ? commissionRate : 0.03);

      totalVendasMes += sellerSales.total;
      totalComissoesMes += commissionMonth;

      return {
        ...v,
        salesMonth: sellerSales.total,
        salesCount: sellerSales.count,
        commissionMonth,
      };
    });

    return {
      success: true,
      data,
      metrics: {
        total: vendedoresList.length,
        ativos,
        inativos,
        totalVendasMes,
        totalComissoesMes,
      },
    };
  } catch (err: unknown) {
    console.error('[getVendedoresAction] Erro ao buscar vendedores:', err);
    return {
      success: false,
      data: [],
      metrics: {
        total: 0,
        ativos: 0,
        inativos: 0,
        totalVendasMes: 0,
        totalComissoesMes: 0,
      },
      error: err instanceof Error ? err.message : 'Erro ao consultar vendedores.',
    };
  }
}
