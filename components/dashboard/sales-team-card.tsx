'use client';

import * as React from 'react';
import Link from 'next/link';
import { Award, ChevronRight, Users } from 'lucide-react';
import { brl } from '@/lib/utils/format';
import { cn } from '@/lib/utils/cn';
import { DashboardSellerRank } from '@/app/actions/dashboard';

export interface SalesTeamCardProps {
  sellers?: DashboardSellerRank[];
  periodBadge?: string;
  masked?: boolean;
}

export function SalesTeamCard({
  sellers = [],
  periodBadge = 'Desempenho',
  masked = false,
}: SalesTeamCardProps) {
  const activeSellers = sellers ?? [];
  const maxSales = Math.max(...activeSellers.map((s) => s.salesTotal), 0);
  const totalCommission = activeSellers.reduce((acc, s) => acc + s.commission, 0);

  return (
    <div className="flex flex-col justify-between rounded-5 border border-border/80 bg-surface p-5 sm:p-6 shadow-1">
      {/* Header */}
      <div className="flex items-center justify-between pb-3 border-b border-border/50">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="font-display text-tgph-3 font-bold text-fg-primary">
              Performance Comercial
            </h2>
            <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
              {periodBadge}
            </span>
          </div>
          <p className="text-tgph-1 text-fg-muted mt-0.5">
            Faturamento individual e comissões provisionadas
          </p>
        </div>

        <Link
          href="/representantes"
          className="inline-flex items-center gap-1 text-xs font-semibold text-accent-9 hover:underline"
        >
          Equipe <ChevronRight size={13} />
        </Link>
      </div>

      {/* Sellers List */}
      <div className="my-3 space-y-4">
        {activeSellers.length === 0 ? (
          <div className="py-8 text-center text-fg-muted text-xs flex flex-col items-center justify-center gap-2">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-brand-100 text-fg-muted">
              <Users size={18} />
            </div>
            <p>Nenhum vendedor cadastrado ou com movimentação no período.</p>
          </div>
        ) : (
          activeSellers.map((seller, idx) => {
            const isWinner = idx === 0 && seller.salesTotal > 0;
            const sharePercent = maxSales > 0 ? Math.round((seller.salesTotal / maxSales) * 100) : 0;

            return (
              <div key={seller.id} className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="relative">
                      <div
                        className={cn(
                          'flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-tr text-white text-xs font-extrabold shadow-sm',
                          seller.avatarColor,
                        )}
                      >
                        {seller.initials}
                      </div>
                      {isWinner && (
                        <span className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-amber-500 text-[10px] text-white shadow-xs" title="Líder de Vendas">
                          <Award size={10} />
                        </span>
                      )}
                    </div>

                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="text-tgph-1 font-bold text-fg-primary truncate">
                          {seller.name}
                        </p>
                        {isWinner && (
                          <span className="rounded bg-amber-500/15 px-1.5 py-0.2 text-[10px] font-black text-amber-600 dark:text-amber-400">
                            Top Vendedor 🏆
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-fg-muted">
                        {seller.salesCount} {seller.salesCount === 1 ? 'pedido' : 'pedidos'} • Comissão: {masked ? 'R$ ••••••' : brl(seller.commission, false)}
                      </p>
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <p className="text-tgph-2 font-bold text-fg-primary tabular-nums">
                      {masked ? 'R$ ••••••' : brl(seller.salesTotal, false)}
                    </p>
                    <p className="text-[11px] text-fg-muted font-medium">
                      {masked ? '••••••' : `${seller.salesCount} ${seller.salesCount === 1 ? 'venda' : 'vendas'}`}
                    </p>
                  </div>
                </div>

                {/* Progress Bar */}
                <div className="h-1.5 w-full rounded-full bg-brand-200 overflow-hidden">
                  <div
                    className={cn(
                      'h-full rounded-full transition-all duration-500',
                      isWinner ? 'bg-emerald-500' : 'bg-accent-9',
                    )}
                    style={{ width: `${seller.salesTotal > 0 ? Math.min(100, Math.max(sharePercent, 4)) : 0}%` }}
                  />
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Footer */}
      <div className="pt-3 border-t border-border/50 flex items-center justify-between text-[11px] text-fg-muted">
        <span>Comissão total estimada no período:</span>
        <strong className="text-tgph-2 font-bold text-fg-primary">
          {masked ? 'R$ ••••••' : brl(totalCommission, false)}
        </strong>
      </div>
    </div>
  );
}
