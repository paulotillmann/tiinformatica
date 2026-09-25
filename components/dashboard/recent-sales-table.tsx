'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  FileText,
  Search,
  ExternalLink,
  ChevronRight,
  Filter,
  CheckCircle2,
  Clock,
  Ban,
  ArrowUpRight,
} from 'lucide-react';
import { brl, dateBR } from '@/lib/utils/format';
import { cn } from '@/lib/utils/cn';

import { DashboardRecentSale } from '@/app/actions/dashboard';

interface SaleItem {
  id: string;
  code: string;
  clientName: string;
  clientDoc: string;
  date: string;
  time: string;
  amount: number;
  status: 'Aberto' | 'Fechado' | 'Faturado' | 'Cancelado';
  seller: string;
  itemsCount?: number;
}



export interface RecentSalesTableProps {
  sales?: DashboardRecentSale[];
  periodBadge?: string;
  masked?: boolean;
}

export function RecentSalesTable({
  sales,
  periodBadge,
  masked = false,
}: RecentSalesTableProps) {
  const [searchTerm, setSearchTerm] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState<string>('todos');

  const activeSales = sales ?? [];

  const filteredSales = activeSales.filter((sale) => {
    const matchesSearch =
      sale.clientName.toLowerCase().includes(searchTerm.toLowerCase()) ||
      sale.code.includes(searchTerm) ||
      sale.seller.toLowerCase().includes(searchTerm.toLowerCase());

    const matchesStatus =
      statusFilter === 'todos' || sale.status.toLowerCase() === statusFilter.toLowerCase();

    return matchesSearch && matchesStatus;
  });

  const getStatusBadge = (status: SaleItem['status']) => {
    switch (status) {
      case 'Aberto':
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/10 px-2.5 py-0.5 text-[9pt] font-bold lowercase text-sky-600 dark:text-sky-400">
            <Clock size={11} />
            Aberto
          </span>
        );
      case 'Fechado':
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2.5 py-0.5 text-[9pt] font-bold lowercase text-amber-600 dark:text-amber-400">
            <Clock size={11} />
            Fechado
          </span>
        );
      case 'Faturado':
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[9pt] font-bold lowercase text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 size={11} />
            Faturado
          </span>
        );
      case 'Cancelado':
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-brand-200 px-2.5 py-0.5 text-[9pt] font-bold lowercase text-fg-muted">
            <Ban size={11} />
            Cancelado
          </span>
        );
    }
  };

  return (
    <div className="flex flex-col justify-between rounded-4 border border-border bg-surface p-4 xl:p-5 shadow-xs">
      {/* Header with Search & Filter */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3.5 border-b border-border">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="font-display text-sm xl:text-base font-bold text-fg-primary">
              Últimas Pré-vendas & Vendas
            </h2>
          </div>
          <p className="text-xs xl:text-[13px] text-fg-muted mt-0.5">
            Documentos auxiliares e pedidos recentes emitidos no caixa
          </p>
        </div>

        {/* Filters and Search Bar */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Quick Search */}
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-muted" />
            <input
              type="text"
              placeholder="Buscar cliente, cód..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="h-8.5 w-40 sm:w-48 rounded-3 border border-border bg-surface pl-8 pr-3 text-xs text-fg-primary placeholder:text-fg-muted focus:border-accent-9"
            />
          </div>

          {/* Status Tabs */}
          <div className="flex items-center rounded-3 bg-brand-100 p-0.5 border border-border/40 text-xs">
            {['todos', 'Aberto', 'Fechado', 'Faturado'].map((status) => (
              <button
                key={status}
                onClick={() => setStatusFilter(status)}
                className={cn(
                  'rounded-2 px-2.5 py-1 text-[11px] xl:text-xs font-semibold transition-all capitalize cursor-pointer',
                  statusFilter === status
                    ? 'bg-surface text-fg-primary shadow-xs font-bold'
                    : 'text-fg-muted hover:text-fg-primary',
                )}
              >
                {status}
              </button>
            ))}
          </div>

          <Link
            href="/pre-venda"
            className="inline-flex items-center gap-1 text-xs font-semibold text-accent-9 hover:underline ml-1"
          >
            Ver todas <ChevronRight size={13} />
          </Link>
        </div>
      </div>

      {/* Table */}
      <div className="overflow-x-auto my-2">
        <table className="w-full text-left text-xs xl:text-[13px]">
          <thead>
            <tr className="border-b border-border text-fg-muted text-[11px] xl:text-xs font-semibold uppercase tracking-wider">
              <th className="py-2.5 px-3">Venda / Data</th>
              <th className="py-2.5 px-3">Cliente</th>
              <th className="py-2.5 px-3 hidden sm:table-cell">Vendedor</th>
              <th className="py-2.5 px-3 text-center">Status</th>
              <th className="py-2.5 px-3 text-right">Valor Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/50">
            {filteredSales.map((sale) => (
              <tr
                key={sale.id}
                className="group hover:bg-brand-50/60 transition-colors"
              >
                {/* Code & Date */}
                <td className="py-2.5 px-3 whitespace-nowrap">
                  <span className="font-mono text-xs xl:text-[13px] font-bold text-accent-9 block">
                    #{sale.code}
                  </span>
                  <span className="text-[11px] xl:text-xs text-fg-muted">
                    {dateBR(sale.date)} • {sale.time}
                  </span>
                </td>

                {/* Client */}
                <td className="py-2.5 px-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="flex h-6.5 w-6.5 shrink-0 items-center justify-center rounded-full bg-brand-100 text-xs font-bold text-fg-secondary">
                      {sale.clientName.charAt(0)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs xl:text-[13px] font-bold text-fg-primary truncate" title={sale.clientName}>
                        {sale.clientName}
                      </p>
                      <p className="text-[11px] text-fg-muted font-mono">{sale.clientDoc}</p>
                    </div>
                  </div>
                </td>

                {/* Seller */}
                <td className="py-2.5 px-3 text-xs xl:text-[13px] text-fg-secondary whitespace-nowrap hidden sm:table-cell">
                  {sale.seller}
                </td>

                {/* Status */}
                <td className="py-2.5 px-3 whitespace-nowrap text-center">
                  {getStatusBadge(sale.status)}
                </td>

                {/* Amount & Quick Action */}
                <td className="py-2.5 px-3 text-right whitespace-nowrap">
                  <div className="flex items-center justify-end gap-1.5">
                    <span className="font-mono text-xs xl:text-[13px] font-bold text-fg-primary tabular-nums">
                      {masked ? 'R$ ••••••' : brl(sale.amount, false)}
                    </span>
                    <Link
                      href={`/pre-venda?id=${sale.code}`}
                      className="inline-flex h-6.5 w-6.5 items-center justify-center rounded-2 text-fg-muted hover:bg-brand-100 hover:text-accent-9 transition-colors"
                      title="Visualizar pedido"
                    >
                      <ArrowUpRight size={14} />
                    </Link>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {filteredSales.length === 0 && (
        <div className="py-8 text-center text-fg-muted text-xs">
          Nenhuma venda encontrada com os filtros selecionados.
        </div>
      )}

      {/* Footer */}
      <div className="pt-3 border-t border-border flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-fg-muted">
        <span>Exibindo {filteredSales.length} de {activeSales.length} vendas registradas{periodBadge ? ` — ${periodBadge}` : ''}</span>
        <div className="flex items-center gap-2">
          <span>Total Selecionado:</span>
          <strong className="font-mono text-xs xl:text-[13px] font-bold text-fg-primary">
            {masked ? 'R$ ••••••' : brl(filteredSales.reduce((acc, s) => acc + s.amount, 0), false)}
          </strong>
        </div>
      </div>
    </div>
  );
}
