'use client';

import * as React from 'react';
import {
  TrendingUp,
  TrendingDown,
  Minus,
  DollarSign,
} from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import { brl } from '@/lib/utils/format';

export interface RevenueKpiCardProps {
  grossValue: number;
  netValue: number;
  costValue?: number;
  marginPercent?: number;
  trend?: number;
  grossSparkline?: number[];
  netSparkline?: number[];
  masked?: boolean;
}

export function RevenueKpiCard({
  grossValue,
  netValue,
  costValue = 0,
  marginPercent = 0,
  trend = 0,
  grossSparkline,
  netSparkline,
  masked = false,
}: RevenueKpiCardProps) {
  // Estado para alternar entre visualização Líquida e Bruta sem alterar o tamanho do card
  const [viewMode, setViewMode] = React.useState<'gross' | 'net'>('gross');

  const isGross = viewMode === 'gross';
  const mainValue = isGross ? grossValue : netValue;
  const secondaryValue = isGross ? netValue : grossValue;
  const activeSparkline = isGross ? grossSparkline : (netSparkline ?? grossSparkline);

  const trendDirection = trend > 0 ? 'up' : trend < 0 ? 'down' : 'neutral';

  // Sparkline calculation
  const hasSparkline = !!(activeSparkline && activeSparkline.length > 1);
  const max = hasSparkline ? Math.max(...activeSparkline!, 1) : 1;
  const min = hasSparkline ? Math.min(...activeSparkline!, 0) : 0;
  const range = max - min || 1;
  const height = 32;
  const width = 90;

  const points = hasSparkline
    ? activeSparkline!
        .map((val, idx) => {
          const x = (idx / (activeSparkline!.length - 1)) * width;
          const y = height - ((val - min) / range) * (height - 6) - 3;
          return `${x},${y}`;
        })
        .join(' ')
    : '';

  const displayMainValue = masked ? 'R$ ••••••' : brl(mainValue, false);
  const displaySecondaryValue = masked
    ? '••••••'
    : brl(secondaryValue, false);

  return (
    <div
      className={cn(
        'group relative flex flex-col justify-between overflow-hidden rounded-5 border p-4 sm:p-4.5 transition-all duration-200 min-w-0',
        'bg-gradient-to-br from-[#0a0f1d] via-[#0f172a] to-[#050811] text-white border-slate-800 shadow-md hover:border-sky-500/50 hover:shadow-[0_0_20px_rgba(0,229,255,0.2)]'
      )}
    >
      {/* Top row: Title, Switcher and Icon */}
      <div>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <p
              className="text-tgph-2 font-semibold tracking-tight truncate leading-tight text-slate-300"
              title={isGross ? 'Faturamento Bruto (Total de Vendas)' : 'Faturamento Líquido (Vendas - Custos)'}
            >
              {isGross ? 'Faturamento Bruto' : 'Faturamento Líquido'}
            </p>

            {/* Mini toggle discreto integrado ao cabeçalho (sem aumentar altura) */}
            <div className="inline-flex items-center bg-slate-900 border border-slate-700/70 rounded-full p-0.5 shrink-0">
              <button
                type="button"
                onClick={() => setViewMode('gross')}
                className={cn(
                  'px-1.5 py-0.2 text-[10px] font-bold rounded-full transition-all leading-tight',
                  isGross
                    ? 'bg-sky-500 text-slate-950 font-extrabold shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                )}
                title="Ver Faturamento Bruto (Total Vendido)"
              >
                Bruto
              </button>
              <button
                type="button"
                onClick={() => setViewMode('net')}
                className={cn(
                  'px-1.5 py-0.2 text-[10px] font-bold rounded-full transition-all leading-tight',
                  !isGross
                    ? 'bg-emerald-400 text-slate-950 font-extrabold shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                )}
                title="Ver Faturamento Líquido (Valor Vendido - Custo dos Produtos)"
              >
                Líq
              </button>
            </div>
          </div>

          {/* Ícone padrão idêntico aos outros cards */}
          <div className="flex h-8 w-8 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-3.5 bg-sky-500/20 text-[#00e5ff] ring-1 ring-sky-500/30 transition-transform group-hover:scale-105">
            <DollarSign size={18} strokeWidth={2} />
          </div>
        </div>

        {/* Value row: Main Value & Secondary Metric Badge */}
        <div className="mt-1 flex items-baseline justify-between gap-1.5 min-w-0 overflow-hidden">
          <span
            className={cn(
              'font-display text-tgph-6 sm:text-tgph-7 font-extrabold tracking-tight tabular-nums whitespace-nowrap truncate leading-none select-none text-white',
              masked && 'tracking-widest font-mono text-tgph-5'
            )}
            title={masked ? 'Valor oculto por privacidade' : brl(mainValue, false)}
          >
            {displayMainValue}
          </span>

          {/* Badge com o valor complementar */}
          <span
            className={cn(
              'text-[10.5px] font-semibold px-2 py-0.5 rounded-full border leading-tight shrink-0 select-none truncate tabular-nums',
              isGross
                ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                : 'bg-sky-500/10 text-sky-400 border-sky-500/30'
            )}
            title={
              isGross
                ? `Faturamento Líquido (Vendido - Custo): ${brl(netValue, false)} (${marginPercent}% margem)`
                : `Faturamento Bruto: ${brl(grossValue, false)}`
            }
          >
            {masked
              ? 'Líq: R$ ••••••'
              : isGross
              ? `Líq: ${displaySecondaryValue}`
              : `Bruto: ${displaySecondaryValue}`}
          </span>
        </div>
      </div>

      {/* Middle/Bottom: Trend and Sparkline (Nivelado rigorosamente com os outros 3 cards) */}
      <div className="mt-2.5 flex items-end justify-between gap-2.5 pt-2 border-t border-slate-800/80 min-w-0">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center gap-1.5 text-tgph-1 font-semibold leading-none">
            {trendDirection === 'up' && (
              <span className="inline-flex items-center rounded px-1.5 py-0.5 whitespace-nowrap text-emerald-400 bg-emerald-500/15">
                <TrendingUp size={11} className="mr-0.5 shrink-0" />
                +{trend}%
              </span>
            )}
            {trendDirection === 'down' && (
              <span className="inline-flex items-center rounded px-1.5 py-0.5 whitespace-nowrap text-rose-400 bg-rose-500/15">
                <TrendingDown size={11} className="mr-0.5 shrink-0" />
                -{Math.abs(trend)}%
              </span>
            )}
            {trendDirection === 'neutral' && (
              <span className="inline-flex items-center rounded px-1.5 py-0.5 whitespace-nowrap text-slate-400 bg-slate-800">
                <Minus size={11} className="mr-0.5 shrink-0" />
                {trend}%
              </span>
            )}
          </div>
          <p
            className="text-[11px] truncate leading-tight text-slate-400 mt-0.5"
            title={
              masked
                ? 'Margem Líquida'
                : `Margem: ${marginPercent}% • Custo dos produtos: ${brl(costValue, false)}`
            }
          >
            {masked
              ? 'Margem: •••%'
              : `Margem: ${marginPercent}% • Custo: ${brl(costValue, false)}`}
          </p>
        </div>

        {/* Inline Mini Sparkline */}
        {hasSparkline && (
          <div className={cn("w-18 sm:w-22 h-7.5 shrink-0 transition-opacity", masked && "opacity-40")}>
            <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-full overflow-visible">
              <defs>
                <linearGradient id="grad-revenue-kpi" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#00e5ff" stopOpacity={0.45} />
                  <stop offset="100%" stopColor="#00e5ff" stopOpacity="0.0" />
                </linearGradient>
              </defs>
              <polygon
                points={`0,${height} ${points} ${width},${height}`}
                fill="url(#grad-revenue-kpi)"
              />
              <polyline
                fill="none"
                stroke="#00e5ff"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={points}
              />
            </svg>
          </div>
        )}
      </div>
    </div>
  );
}
