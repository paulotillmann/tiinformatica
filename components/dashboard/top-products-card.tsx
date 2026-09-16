'use client';

import * as React from 'react';
import { ChevronRight, Boxes } from 'lucide-react';
import Link from 'next/link';
import { brl } from '@/lib/utils/format';
import { cn } from '@/lib/utils/cn';
import { DashboardProductRank } from '@/app/actions/dashboard';

export interface TopProductsCardProps {
  products?: DashboardProductRank[];
  periodBadge?: string;
  masked?: boolean;
}

export function TopProductsCard({
  products = [],
  periodBadge = 'Curva A/B',
  masked = false,
}: TopProductsCardProps) {
  const activeProducts = products ?? [];
  const maxRevenue = Math.max(...activeProducts.map((p) => p.revenue), 1);

  const curveARevenue = activeProducts
    .filter((p) => p.curve === 'A')
    .reduce((acc, p) => acc + p.revenue, 0);
  const totalRevenue = activeProducts.reduce((acc, p) => acc + p.revenue, 0);
  const curveAPercent =
    totalRevenue > 0 ? Math.round((curveARevenue / totalRevenue) * 100) : 0;

  return (
    <div className="flex flex-col justify-between rounded-5 border border-border/80 bg-surface p-5 sm:p-6 shadow-1">
      {/* Header */}
      <div className="flex items-center justify-between pb-3 border-b border-border/50">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="font-display text-tgph-4 font-bold text-fg-primary">
              Top Produtos & Curva ABC
            </h2>
            <span className="rounded-full bg-accent-9/10 px-2 py-0.5 text-[11px] font-bold text-accent-9">
              {periodBadge}
            </span>
          </div>
          <p className="text-tgph-1 text-fg-muted mt-0.5">
            Itens de maior impacto na receita líquida e giro de estoque
          </p>
        </div>

        <Link
          href="/produtos"
          className="inline-flex items-center gap-1 text-xs font-semibold text-accent-9 hover:underline"
        >
          Ver catálogo <ChevronRight size={13} />
        </Link>
      </div>

      {/* Products List */}
      <div className="my-3 divide-y divide-border/40">
        {activeProducts.length === 0 ? (
          <div className="py-10 text-center text-xs flex flex-col items-center justify-center gap-2">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-brand-100 text-fg-muted">
              <Boxes size={20} />
            </div>
            <p className="font-bold text-fg-primary">Nenhum produto vendido no período</p>
            <p className="text-[11px] text-fg-muted max-w-[280px]">
              Os produtos líderes em vendas e a classificação da Curva ABC aparecerão aqui conforme as vendas forem emitidas.
            </p>
          </div>
        ) : (
          activeProducts.map((prod, idx) => {
            const percent = (prod.revenue / maxRevenue) * 100;
            const isCritical =
              prod.stock <= prod.stockMin && prod.category !== 'Serviços Técnicos';

            return (
              <div key={prod.code} className="py-3.5 space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-2 bg-brand-200 text-xs font-extrabold text-fg-secondary">
                      #{idx + 1}
                    </span>

                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-tgph-2 font-bold text-fg-primary truncate">
                          {prod.name}
                        </span>
                        <span
                          className={cn(
                            'rounded px-1.5 py-0.2 text-[10px] font-black',
                            prod.curve === 'A'
                              ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                              : prod.curve === 'B'
                              ? 'bg-blue-500/15 text-blue-600 dark:text-blue-400'
                              : 'bg-slate-500/15 text-slate-600 dark:text-slate-400',
                          )}
                        >
                          Curva {prod.curve}
                        </span>
                      </div>

                      <div className="flex items-center gap-3 text-[11px] text-fg-muted mt-0.5">
                        <span>Cód: {prod.code}</span>
                        <span>•</span>
                        <span>{prod.category}</span>
                        <span>•</span>
                        <span
                          className={cn(
                            isCritical && 'font-bold text-rose-600 dark:text-rose-400',
                          )}
                        >
                          Estoque:{' '}
                          {prod.category === 'Serviços Técnicos'
                            ? 'Ilimitado'
                            : `${prod.stock} un`}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <p className="text-tgph-2 font-extrabold text-fg-primary tabular-nums">
                      {masked ? 'R$ ••••••' : brl(prod.revenue, false)}
                    </p>
                    <p className="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold">
                      {masked ? '••••••' : `${prod.unitsSold} ${prod.unitsSold === 1 ? 'un' : 'un'} • Margem ${prod.margin}%`}
                    </p>
                  </div>
                </div>

                {/* Progress bar */}
                <div className="h-1.5 w-full rounded-full bg-brand-200 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#0284c7] via-[#38bdf8] to-[#00e5ff] transition-all duration-500 shadow-xs"
                    style={{ width: `${Math.min(100, Math.max(percent, 3))}%` }}
                  />
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Footer */}
      <div className="pt-3 border-t border-border/50 flex items-center justify-between text-[11px] text-fg-muted">
        <span>
          {activeProducts.length > 0 && curveAPercent > 0
            ? `* Curva A responde por ${curveAPercent}% da receita dos líderes`
            : 'Classificação dinâmica por Curva ABC'}
        </span>
        <span className="font-semibold text-fg-primary">
          {activeProducts.length}{' '}
          {activeProducts.length === 1 ? 'produto no ranking' : 'produtos no ranking'}
        </span>
      </div>
    </div>
  );
}
