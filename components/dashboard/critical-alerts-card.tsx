'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
} from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import { DashboardAlertItem } from '@/app/actions/dashboard';

export interface CriticalAlertsCardProps {
  alerts?: DashboardAlertItem[];
}

export function CriticalAlertsCard({ alerts = [] }: CriticalAlertsCardProps) {
  const activeAlerts = alerts ?? [];
  const criticalCount = activeAlerts.filter((a) => a.severity === 'high').length;

  return (
    <div className="flex flex-col justify-between rounded-5 border border-border/80 bg-surface p-5 sm:p-6 shadow-1">
      {/* Header */}
      <div className="flex items-center justify-between pb-3 border-b border-border/50">
        <div className="flex items-center gap-2">
          <div
            className={cn(
              'flex h-7 w-7 items-center justify-center rounded-3',
              activeAlerts.length > 0
                ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
            )}
          >
            {activeAlerts.length > 0 ? (
              <AlertTriangle size={16} />
            ) : (
              <CheckCircle2 size={16} />
            )}
          </div>
          <div>
            <h2 className="font-display text-tgph-3 font-bold text-fg-primary">
              Alertas & Ações Imediatas
            </h2>
            <p className="text-[11px] text-fg-muted">
              Pendências que requerem atenção operacional no dia
            </p>
          </div>
        </div>

        {activeAlerts.length > 0 ? (
          <span
            className={cn(
              'rounded-full px-2 py-0.5 text-[11px] font-bold',
              criticalCount > 0
                ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                : 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
            )}
          >
            {criticalCount > 0 ? `${criticalCount} Críticos` : `${activeAlerts.length} Pendências`}
          </span>
        ) : (
          <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
            Tudo OK
          </span>
        )}
      </div>

      {/* Alerts List */}
      <div className="my-3 space-y-2.5">
        {activeAlerts.length === 0 ? (
          <div className="py-7 text-center text-xs flex flex-col items-center justify-center gap-2">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 size={20} />
            </div>
            <p className="font-bold text-fg-primary">Tudo em conformidade!</p>
            <p className="text-[11px] text-fg-muted max-w-[280px]">
              Nenhum alerta crítico de ruptura de estoque, títulos vencidos ou pendências fiscais no momento.
            </p>
          </div>
        ) : (
          activeAlerts.map((alert) => (
            <div
              key={alert.id}
              className={cn(
                'group rounded-4 p-3 border transition-all duration-150',
                alert.severity === 'high'
                  ? 'bg-rose-500/5 border-rose-500/20 hover:border-rose-500/40'
                  : 'bg-brand-100/60 border-border/60 hover:border-border',
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        'h-2 w-2 rounded-full shrink-0',
                        alert.severity === 'high' ? 'bg-rose-500' : 'bg-amber-500',
                      )}
                    />
                    <h3 className="text-tgph-1 font-bold text-fg-primary truncate">
                      {alert.title}
                    </h3>
                  </div>
                  <p className="text-[11px] text-fg-muted pl-4">
                    {alert.description}
                  </p>
                </div>
              </div>

              <div className="mt-2 pl-4 flex items-center justify-between">
                <Link
                  href={alert.actionHref}
                  className={cn(
                    'inline-flex items-center gap-1 text-[11px] font-bold transition-colors',
                    alert.severity === 'high'
                      ? 'text-rose-600 hover:text-rose-700 dark:text-rose-400'
                      : 'text-accent-9 hover:text-accent-10',
                  )}
                >
                  <span>{alert.actionLabel}</span>
                  <ArrowRight
                    size={12}
                    className="transition-transform group-hover:translate-x-0.5"
                  />
                </Link>
              </div>
            </div>
          ))
        )}
      </div>

      <div className="pt-2 border-t border-border/50 text-center">
        <p className="text-[11px] text-fg-muted">
          Monitoramento em tempo real com base nos registros do banco de dados
        </p>
      </div>
    </div>
  );
}
