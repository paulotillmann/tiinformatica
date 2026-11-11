'use client';

import * as React from 'react';
import { ArrowDownCircle, ArrowUpCircle, Wallet } from 'lucide-react';
import { brl } from '@/lib/utils/format';
import { cn } from '@/lib/utils/cn';
import { DashboardFlowItem } from '@/app/actions/dashboard';

export interface FinancialFlowChartProps {
  flowData?: DashboardFlowItem[];
  totalInflow?: number;
  totalOutflow?: number;
  netBalance?: number;
  masked?: boolean;
}

function formatCompactBRL(value: number): string {
  if (value <= 0) return 'R$ 0';
  if (value >= 1_000_000) {
    return `R$ ${(value / 1_000_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}M`;
  }
  if (value >= 10_000) {
    return `R$ ${(value / 1_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}k`;
  }
  return brl(value, false);
}

export function FinancialFlowChart({
  flowData = [],
  totalInflow: propTotalInflow,
  totalOutflow: propTotalOutflow,
  netBalance: propNetBalance,
  masked = false,
}: FinancialFlowChartProps) {
  const [viewFilter, setViewFilter] = React.useState<'active' | 'all'>('active');
  const [hoveredIdx, setHoveredIdx] = React.useState<number | null>(null);

  const normalizedData = React.useMemo(() => {
    return (flowData ?? []).map((d) => ({
      period: d.period,
      inflow: Number(d.inflow) || 0,
      outflow: Number(d.outflow) || 0,
    }));
  }, [flowData]);

  const monthsWithMovement = React.useMemo(
    () => normalizedData.filter((d) => d.inflow > 0 || d.outflow > 0),
    [normalizedData],
  );

  const displayData = React.useMemo(() => {
    if (viewFilter === 'active' && monthsWithMovement.length > 0) {
      return monthsWithMovement;
    }
    return normalizedData;
  }, [viewFilter, monthsWithMovement, normalizedData]);

  const computedInflow = normalizedData.reduce((acc, d) => acc + d.inflow, 0);
  const computedOutflow = normalizedData.reduce((acc, d) => acc + d.outflow, 0);

  const totalInflow =
    typeof propTotalInflow === 'number' && propTotalInflow > 0 ? propTotalInflow : computedInflow;
  const totalOutflow =
    typeof propTotalOutflow === 'number' && propTotalOutflow > 0 ? propTotalOutflow : computedOutflow;
  const netBalance =
    typeof propNetBalance === 'number' && (propTotalInflow || propTotalOutflow)
      ? propNetBalance
      : totalInflow - totalOutflow;

  const hasAnyMovement = totalInflow > 0 || totalOutflow > 0 || monthsWithMovement.length > 0;
  const maxVal = Math.max(
    ...displayData.map((d) => Math.max(d.inflow, d.outflow)),
    100,
  ) * 1.15;

  const isSuperavit = netBalance >= 0;
  const BAR_MAX_HEIGHT_PX = 156;
  const isCompactMode = displayData.length > 6;

  return (
    <div className="flex flex-col justify-between rounded-5 border border-border/80 bg-surface p-5 sm:p-6 shadow-1 h-full">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-border/50">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="font-display text-tgph-4 font-bold text-fg-primary">
              Fluxo Financeiro Mensal
            </h2>
            <span
              className={cn(
                'rounded-full px-2 py-0.5 text-[11px] font-bold',
                !hasAnyMovement
                  ? 'bg-brand-200 text-fg-muted'
                  : isSuperavit
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                  : 'bg-rose-500/10 text-rose-600 dark:text-rose-400',
              )}
            >
              {!hasAnyMovement
                ? 'Sem Movimentação'
                : isSuperavit
                ? 'Superavitário'
                : 'Déficit no Período'}
            </span>
          </div>
          <p className="text-tgph-1 text-fg-muted mt-0.5">
            Entradas (Contas a Receber) vs Saídas (Contas a Pagar)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Legend */}
          <div className="flex items-center gap-3 text-xs font-semibold">
            <div className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
              <span className="h-2.5 w-2.5 rounded-xs bg-emerald-500" />
              <span>Entradas</span>
            </div>
            <div className="flex items-center gap-1.5 text-rose-600 dark:text-rose-400">
              <span className="h-2.5 w-2.5 rounded-xs bg-rose-500" />
              <span>Saídas</span>
            </div>
          </div>

          {/* Toggle Meses Ativos vs 12 Meses */}
          {normalizedData.length > monthsWithMovement.length && monthsWithMovement.length > 0 && (
            <div className="flex items-center rounded-3 bg-brand-100 p-0.5 border border-border/40 text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => setViewFilter('active')}
                className={cn(
                  'rounded-2 px-2 py-1 transition-all cursor-pointer',
                  viewFilter === 'active'
                    ? 'bg-surface text-accent-9 shadow-1 font-bold'
                    : 'text-fg-muted hover:text-fg-primary',
                )}
              >
                Com Movimento ({monthsWithMovement.length})
              </button>
              <button
                type="button"
                onClick={() => setViewFilter('all')}
                className={cn(
                  'rounded-2 px-2 py-1 transition-all cursor-pointer',
                  viewFilter === 'all'
                    ? 'bg-surface text-accent-9 shadow-1 font-bold'
                    : 'text-fg-muted hover:text-fg-primary',
                )}
              >
                12 Meses
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Vertical Bar Chart Visualization */}
      {!hasAnyMovement ? (
        <div className="my-10 flex flex-col items-center justify-center text-center p-6 text-fg-muted">
          <div className="rounded-full bg-brand-100 p-3 mb-2 text-fg-muted">
            <Wallet size={24} />
          </div>
          <p className="text-sm font-semibold text-fg-primary">
            Nenhum lançamento financeiro registrado no ano
          </p>
          <p className="text-xs text-fg-muted mt-1 max-w-[260px]">
            O fluxo de caixa exibirá entradas e saídas mensais com base nos títulos a pagar e a receber.
          </p>
        </div>
      ) : (
        <div className="relative my-4 flex-1 flex flex-col justify-end">
          {/* Plot Area with Horizontal Grid Lines + Vertical Bars */}
          <div className="relative pt-6">
            {/* Horizontal dashed reference lines */}
            <div
              className="pointer-events-none absolute inset-x-0 top-6 flex flex-col justify-between"
              style={{ height: `${BAR_MAX_HEIGHT_PX}px` }}
            >
              {[1, 0.75, 0.5, 0.25, 0].map((ratio, idx) => (
                <div
                  key={idx}
                  className="w-full border-b border-dashed border-border/60 flex items-center"
                />
              ))}
            </div>

            {/* Columns Grid */}
            <div
              className="relative z-10 grid gap-2 sm:gap-3 items-end"
              style={{
                gridTemplateColumns: `repeat(${displayData.length}, minmax(0, 1fr))`,
              }}
            >
              {displayData.map((item, idx) => {
                const inHeightPx =
                  item.inflow > 0
                    ? Math.max(Math.round((item.inflow / maxVal) * BAR_MAX_HEIGHT_PX), 10)
                    : 4;
                const outHeightPx =
                  item.outflow > 0
                    ? Math.max(Math.round((item.outflow / maxVal) * BAR_MAX_HEIGHT_PX), 10)
                    : 4;
                const monthBalance = item.inflow - item.outflow;
                const isHovered = hoveredIdx === idx;

                return (
                  <div
                    key={item.period}
                    className="group relative flex flex-col items-center justify-end"
                    onMouseEnter={() => setHoveredIdx(idx)}
                    onMouseLeave={() => setHoveredIdx(null)}
                  >
                    {/* Floating Tooltip on Hover */}
                    {isHovered && (
                      <div className="pointer-events-none absolute -top-16 z-30 rounded-3 border border-border bg-surface/95 px-2.5 py-1.5 text-[11px] shadow-3 backdrop-blur-xs whitespace-nowrap">
                        <p className="font-bold text-fg-primary text-center border-b border-border/50 pb-0.5 mb-1">
                          {item.period}
                        </p>
                        <div className="flex items-center justify-between gap-3 text-emerald-600 dark:text-emerald-400 font-semibold">
                          <span>Entradas:</span>
                          <span className="tabular-nums">
                            {masked ? 'R$ ••••' : brl(item.inflow, false)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-3 text-rose-600 dark:text-rose-400 font-semibold">
                          <span>Saídas:</span>
                          <span className="tabular-nums">
                            {masked ? 'R$ ••••' : brl(item.outflow, false)}
                          </span>
                        </div>
                        <div
                          className={cn(
                            'flex items-center justify-between gap-3 font-bold pt-0.5 mt-0.5 border-t border-border/50',
                            monthBalance >= 0
                              ? 'text-accent-9'
                              : 'text-rose-600 dark:text-rose-400',
                          )}
                        >
                          <span>Saldo:</span>
                          <span className="tabular-nums">
                            {masked
                              ? 'R$ ••••'
                              : monthBalance >= 0
                              ? `+${brl(monthBalance, false)}`
                              : `-${brl(Math.abs(monthBalance), false)}`}
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Vertical Bars Side-by-Side Container */}
                    <div
                      className="flex items-end justify-center gap-1 sm:gap-2 w-full px-0.5"
                      style={{ height: `${BAR_MAX_HEIGHT_PX}px` }}
                    >
                      {/* Inflow Vertical Bar */}
                      <div className="flex flex-col items-center justify-end flex-1 max-w-[34px] h-full">
                        {item.inflow > 0 && !isCompactMode && (
                          <span className="mb-1 text-[9.5px] sm:text-[10px] font-bold text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap leading-none">
                            {masked ? '•••' : formatCompactBRL(item.inflow)}
                          </span>
                        )}
                        <div
                          className={cn(
                            'w-full rounded-t-2 transition-all duration-300 shadow-xs cursor-pointer',
                            item.inflow > 0
                              ? 'bg-gradient-to-t from-emerald-600 to-emerald-400 group-hover:brightness-110'
                              : 'bg-brand-200/50',
                          )}
                          style={{ height: `${inHeightPx}px` }}
                          title={`Entradas (${item.period}): ${brl(item.inflow, false)}`}
                        />
                      </div>

                      {/* Outflow Vertical Bar */}
                      <div className="flex flex-col items-center justify-end flex-1 max-w-[34px] h-full">
                        {item.outflow > 0 && !isCompactMode && (
                          <span className="mb-1 text-[9.5px] sm:text-[10px] font-bold text-rose-600 dark:text-rose-400 tabular-nums whitespace-nowrap leading-none">
                            {masked ? '•••' : formatCompactBRL(item.outflow)}
                          </span>
                        )}
                        <div
                          className={cn(
                            'w-full rounded-t-2 transition-all duration-300 shadow-xs cursor-pointer',
                            item.outflow > 0
                              ? 'bg-gradient-to-t from-rose-600 to-rose-400 group-hover:brightness-110'
                              : 'bg-brand-200/50',
                          )}
                          style={{ height: `${outHeightPx}px` }}
                          title={`Saídas (${item.period}): ${brl(item.outflow, false)}`}
                        />
                      </div>
                    </div>

                    {/* X Axis Month Label */}
                    <span className="mt-2 text-[11px] sm:text-xs font-bold text-fg-primary whitespace-nowrap">
                      {item.period}
                    </span>

                    {/* Monthly Inflow & Outflow Values Explicitly Displayed */}
                    {!isCompactMode ? (
                      <div className="mt-1 w-full rounded-2 bg-brand-50/80 border border-border/60 px-1.5 py-1 flex flex-col gap-0.5 text-[10px] leading-tight">
                        <div
                          className="flex items-center justify-between gap-1 text-emerald-600 dark:text-emerald-400 font-semibold tabular-nums"
                          title="Total de Entradas no mês"
                        >
                          <span className="text-[9px] uppercase opacity-80">Ent:</span>
                          <span className="font-bold truncate">
                            {masked ? '••••' : brl(item.inflow, false)}
                          </span>
                        </div>
                        <div
                          className="flex items-center justify-between gap-1 text-rose-600 dark:text-rose-400 font-semibold tabular-nums"
                          title="Total de Saídas no mês"
                        >
                          <span className="text-[9px] uppercase opacity-80">Saí:</span>
                          <span className="font-bold truncate">
                            {masked ? '••••' : brl(item.outflow, false)}
                          </span>
                        </div>
                      </div>
                    ) : (
                      (item.inflow > 0 || item.outflow > 0) && (
                        <div className="mt-0.5 flex flex-col items-center text-[9px] leading-tight tabular-nums">
                          <span className="font-bold text-emerald-600 dark:text-emerald-400">
                            {masked ? '••' : formatCompactBRL(item.inflow)}
                          </span>
                          <span className="font-bold text-rose-600 dark:text-rose-400">
                            {masked ? '••' : formatCompactBRL(item.outflow)}
                          </span>
                        </div>
                      )
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Financial Summary Footer Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-4 border-t border-border/50">
        <div className="rounded-3 bg-emerald-500/5 p-3 border border-emerald-500/20">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
            <ArrowDownCircle size={14} />
            <span>Total Recebido (Entradas)</span>
          </div>
          <p className="text-base sm:text-lg font-extrabold text-emerald-600 dark:text-emerald-400 mt-1 tabular-nums">
            {masked ? 'R$ ••••••' : brl(totalInflow, false)}
          </p>
        </div>

        <div className="rounded-3 bg-rose-500/5 p-3 border border-rose-500/20">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-rose-600 dark:text-rose-400">
            <ArrowUpCircle size={14} />
            <span>Total Pago (Saídas)</span>
          </div>
          <p className="text-base sm:text-lg font-extrabold text-rose-600 dark:text-rose-400 mt-1 tabular-nums">
            {masked ? 'R$ ••••••' : brl(totalOutflow, false)}
          </p>
        </div>

        <div className="rounded-3 bg-accent-9/5 p-3 border border-accent-9/20">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-accent-9">
            <Wallet size={14} />
            <span>Saldo Líquido</span>
          </div>
          <p
            className={cn(
              'text-base sm:text-lg font-extrabold mt-1 tabular-nums',
              netBalance >= 0 ? 'text-accent-9' : 'text-rose-600 dark:text-rose-400',
            )}
          >
            {masked
              ? 'R$ ••••••'
              : netBalance >= 0
              ? `+${brl(netBalance, false)}`
              : `-${brl(Math.abs(netBalance), false)}`}
          </p>
        </div>
      </div>
    </div>
  );
}
