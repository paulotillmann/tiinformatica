'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowRight,
  ArrowUpCircle,
  CheckCircle2,
} from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import { brl } from '@/lib/utils/format';
import { DashboardAlertItem } from '@/app/actions/dashboard';

export interface CriticalAlertsCardProps {
  alerts?: DashboardAlertItem[];
  masked?: boolean;
}

function renderStatusBadge(statusTag?: 'overdue' | 'today' | 'week') {
  if (statusTag === 'overdue') {
    return (
      <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/20 shrink-0">
        Vencido
      </span>
    );
  }
  if (statusTag === 'today') {
    return (
      <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/20 shrink-0">
        Vence Hoje
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold bg-sky-500/15 text-sky-600 dark:text-sky-400 border border-sky-500/20 shrink-0">
      Na Semana
    </span>
  );
}

export function CriticalAlertsCard({ alerts = [], masked = false }: CriticalAlertsCardProps) {
  const financeAlerts = React.useMemo(
    () => (alerts ?? []).filter((a) => a.type === 'finance'),
    [alerts],
  );

  const payableAlerts = React.useMemo(
    () => financeAlerts.filter((a) => a.category === 'payable'),
    [financeAlerts],
  );

  const receivableAlerts = React.useMemo(
    () => financeAlerts.filter((a) => a.category === 'receivable'),
    [financeAlerts],
  );

  const totalPayable = React.useMemo(
    () => payableAlerts.reduce((acc, a) => acc + (a.amount ?? 0), 0),
    [payableAlerts],
  );

  const totalReceivable = React.useMemo(
    () => receivableAlerts.reduce((acc, a) => acc + (a.amount ?? 0), 0),
    [receivableAlerts],
  );

  const overdueCount = React.useMemo(
    () => financeAlerts.filter((a) => a.statusTag === 'overdue').length,
    [financeAlerts],
  );

  return (
    <div className="flex flex-col justify-between rounded-5 border border-border/80 bg-surface p-5 sm:p-6 shadow-1">
      {/* Header */}
      <div className="flex items-center justify-between pb-3 border-b border-border/50">
        <div className="flex items-center gap-2">
          <div
            className={cn(
              'flex h-7 w-7 items-center justify-center rounded-3',
              financeAlerts.length > 0
                ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
            )}
          >
            {financeAlerts.length > 0 ? (
              <AlertTriangle size={16} />
            ) : (
              <CheckCircle2 size={16} />
            )}
          </div>
          <div>
            <h2 className="font-display text-tgph-3 font-bold text-fg-primary">
              Alertas &amp; Ações Imediatas
            </h2>
            <p className="text-[11px] text-fg-muted">
              Contas a pagar e a receber vencidas ou da semana
            </p>
          </div>
        </div>

        {financeAlerts.length > 0 ? (
          <span
            className={cn(
              'rounded-full px-2 py-0.5 text-[11px] font-bold shrink-0',
              overdueCount > 0
                ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                : 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
            )}
          >
            {overdueCount > 0
              ? `${overdueCount} Vencido${overdueCount === 1 ? '' : 's'}`
              : `${financeAlerts.length} na Semana`}
          </span>
        ) : (
          <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
            Tudo OK
          </span>
        )}
      </div>

      {/* Dois blocos fixos: 1. Contas a Pagar | 2. Contas a Receber */}
      <div className="my-3.5 space-y-4">
        {/* BLOCO 1: CONTAS A PAGAR */}
        <div className="rounded-4 border border-rose-500/20 bg-rose-500/[0.03] p-3">
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-border/60">
            <div className="flex items-center gap-1.5 min-w-0">
              <ArrowUpCircle size={15} className="text-rose-600 dark:text-rose-400 shrink-0" />
              <span className="text-xs font-bold text-fg-primary truncate">
                Contas a Pagar ({payableAlerts.length})
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-xs font-extrabold text-rose-600 dark:text-rose-400 tabular-nums">
                {masked ? 'R$ •••••' : brl(totalPayable, true)}
              </span>
              <Link
                href="/contas-pagar"
                className="inline-flex items-center gap-0.5 text-[11px] font-bold text-accent-9 hover:underline"
                title="Ir para Contas a Pagar"
              >
                <span>Ver</span>
                <ArrowRight size={11} />
              </Link>
            </div>
          </div>

          {payableAlerts.length === 0 ? (
            <p className="py-3 text-center text-[11px] text-fg-muted">
              Nenhuma conta a pagar vencida ou para os próximos 7 dias.
            </p>
          ) : (
            <div className="mt-2 max-h-48 overflow-y-auto space-y-1.5 pr-1">
              {payableAlerts.map((item) => (
                <Link
                  key={item.id}
                  href="/contas-pagar"
                  className="flex items-center justify-between gap-2 rounded-3 border border-border/60 bg-surface p-2 hover:border-rose-500/40 transition-colors"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-bold text-fg-primary truncate">
                        {item.partyName || item.title}
                      </span>
                      {renderStatusBadge(item.statusTag)}
                    </div>
                    <p className="text-[11px] text-fg-muted truncate mt-0.5">
                      Doc: {item.documento || '—'}
                      {item.parcelaLabel ? ` (${item.parcelaLabel})` : ''} &bull; Venc:{' '}
                      <strong className="text-fg-secondary">{item.dueDateFormatted || '—'}</strong>
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <span className="text-xs font-extrabold text-rose-600 dark:text-rose-400 tabular-nums">
                      {masked ? 'R$ ••••' : brl(item.amount ?? 0, true)}
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>

        {/* BLOCO 2: CONTAS A RECEBER */}
        <div className="rounded-4 border border-emerald-500/20 bg-emerald-500/[0.03] p-3">
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-border/60">
            <div className="flex items-center gap-1.5 min-w-0">
              <ArrowDownCircle size={15} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="text-xs font-bold text-fg-primary truncate">
                Contas a Receber ({receivableAlerts.length})
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-xs font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums">
                {masked ? 'R$ •••••' : brl(totalReceivable, true)}
              </span>
              <Link
                href="/contas-receber"
                className="inline-flex items-center gap-0.5 text-[11px] font-bold text-accent-9 hover:underline"
                title="Ir para Contas a Receber"
              >
                <span>Ver</span>
                <ArrowRight size={11} />
              </Link>
            </div>
          </div>

          {receivableAlerts.length === 0 ? (
            <p className="py-3 text-center text-[11px] text-fg-muted">
              Nenhuma conta a receber vencida ou para os próximos 7 dias.
            </p>
          ) : (
            <div className="mt-2 max-h-48 overflow-y-auto space-y-1.5 pr-1">
              {receivableAlerts.map((item) => (
                <Link
                  key={item.id}
                  href="/contas-receber"
                  className="flex items-center justify-between gap-2 rounded-3 border border-border/60 bg-surface p-2 hover:border-emerald-500/40 transition-colors"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-bold text-fg-primary truncate">
                        {item.partyName || item.title}
                      </span>
                      {renderStatusBadge(item.statusTag)}
                    </div>
                    <p className="text-[11px] text-fg-muted truncate mt-0.5">
                      Doc: {item.documento || '—'}
                      {item.parcelaLabel ? ` (${item.parcelaLabel})` : ''} &bull; Venc:{' '}
                      <strong className="text-fg-secondary">{item.dueDateFormatted || '—'}</strong>
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <span className="text-xs font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums">
                      {masked ? 'R$ ••••' : brl(item.amount ?? 0, true)}
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="pt-2 border-t border-border/50 text-center">
        <p className="text-[11px] text-fg-muted">
          Títulos em aberto vencidos ou com vencimento nos próximos 7 dias
        </p>
      </div>
    </div>
  );
}
