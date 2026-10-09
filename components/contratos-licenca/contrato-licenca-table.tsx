'use client';

import * as React from 'react';
import {
  Search,
  RefreshCw,
  Edit2,
  CheckCircle2,
  Clock,
  XCircle,
  AlertTriangle,
  ShieldCheck,
  ShieldAlert,
  Calendar,
  ChevronDown,
  RotateCw,
  Ban,
  Package,
} from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import PremiumRibbon from '@/components/shadcn-space/pagination/pagination-02';
import { formatarPrazoLicenca } from '@/lib/utils/licenca';
import type {
  ContratoLicencaRow,
  ContratoLicencaStatus,
} from './types';

export interface ContratoLicencaTableProps {
  contratos: ContratoLicencaRow[];
  isLoading: boolean;
  isRefreshing: boolean;
  onRefresh: () => void;
  onEditContrato: (contrato: ContratoLicencaRow) => void;
  onChangeStatus: (id: string, status: ContratoLicencaStatus) => void;
}

const STATUS_BADGES: Record<ContratoLicencaStatus, { label: string; className: string; icon: React.ElementType }> = {
  ATIVO: { label: 'Ativo', className: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20', icon: CheckCircle2 },
  RENOVADO: { label: 'Renovado', className: 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border border-sky-500/20', icon: RotateCw },
  CANCELADO: { label: 'Cancelado', className: 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20', icon: XCircle },
};

export function ContratoLicencaTable({
  contratos,
  isLoading,
  isRefreshing,
  onRefresh,
  onEditContrato,
  onChangeStatus,
}: ContratoLicencaTableProps) {
  const [searchTerm, setSearchTerm] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState<string>('todos');
  const [currentPage, setCurrentPage] = React.useState(1);
  const [openActionId, setOpenActionId] = React.useState<string | null>(null);
  const [dropdownPos, setDropdownPos] = React.useState<{ top: number; left: number } | null>(null);
  const PAGE_SIZE = 15;

  React.useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, statusFilter]);

  // Fecha dropdown no clique externo
  const dropdownRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setOpenActionId(null);
        setDropdownPos(null);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // Filtro
  const filteredContratos = React.useMemo(() => {
    const searchLower = searchTerm.toLowerCase().trim();
    return contratos.filter((c) => {
      const matchesSearch =
        !searchLower ||
        (c.clienteNome && c.clienteNome.toLowerCase().includes(searchLower)) ||
        (c.produtoDescricao && c.produtoDescricao.toLowerCase().includes(searchLower)) ||
        String(c.codigo).includes(searchLower) ||
        (c.vendaNumero && String(c.vendaNumero).includes(searchLower));

      const matchesStatus = statusFilter === 'todos' || c.status === statusFilter;

      return matchesSearch && matchesStatus;
    });
  }, [contratos, searchTerm, statusFilter]);

  const totalPages = Math.ceil(filteredContratos.length / PAGE_SIZE);
  const paginatedContratos = filteredContratos.slice(
    (currentPage - 1) * PAGE_SIZE,
    currentPage * PAGE_SIZE,
  );

  const formatDate = (dateStr: string | null | undefined) => {
    if (!dateStr) return '—';
    const parts = dateStr.slice(0, 10).split('-');
    if (parts.length === 3) {
      return `${parts[2]}/${parts[1]}/${parts[0]}`;
    }
    return dateStr;
  };

  // Cálculo de dias até o vencimento
  const getExpirationBadge = (contrato: ContratoLicencaRow) => {
    if (contrato.status === 'RENOVADO') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold bg-sky-500/10 text-sky-700 dark:text-sky-300">
          <RotateCw size={11} />
          Renovado
        </span>
      );
    }
    if (contrato.status === 'CANCELADO') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold bg-gray-500/10 text-gray-600 dark:text-gray-400">
          <XCircle size={11} />
          Cancelado
        </span>
      );
    }

    if (!contrato.dataVencimento) return null;

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [year, month, day] = contrato.dataVencimento.slice(0, 10).split('-').map(Number);
    const vencDate = new Date(year, month - 1, day, 0, 0, 0, 0);

    const diffTime = vencDate.getTime() - today.getTime();
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

    if (diffDays < 0) {
      const diasVencido = Math.abs(diffDays);
      return (
        <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/30">
          <ShieldAlert size={11} />
          Vencido há {diasVencido} {diasVencido === 1 ? 'dia' : 'dias'}
        </span>
      );
    }

    if (diffDays === 0) {
      return (
        <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold bg-rose-500/15 text-rose-800 dark:text-rose-200 border border-rose-500/40 animate-pulse">
          <AlertTriangle size={11} />
          Vence hoje!
        </span>
      );
    }

    if (diffDays <= 30) {
      return (
        <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30">
          <Clock size={11} />
          Vence em {diffDays} {diffDays === 1 ? 'dia' : 'dias'}
        </span>
      );
    }

    if (diffDays <= 60) {
      return (
        <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold bg-yellow-500/10 text-yellow-800 dark:text-yellow-300 border border-yellow-500/20">
          <Clock size={11} />
          Vence em {diffDays} dias
        </span>
      );
    }

    return (
      <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
        <CheckCircle2 size={11} />
        {diffDays} dias restantes
      </span>
    );
  };

  return (
    <div>
      {/* Search & Filters */}
      <div className="flex flex-col sm:flex-row items-center gap-3 mb-4">
        <div className="relative w-full sm:w-80">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-muted" />
          <Input
            placeholder="Buscar por cliente, produto, nº contrato ou venda..."
            className="pl-9 h-10 text-xs xl:text-[13px]"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>

        {/* Status filter */}
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="h-10 rounded-3 border border-border bg-surface px-3 text-xs xl:text-[13px] text-fg-primary font-semibold focus:ring-2 focus:ring-accent-9/30 cursor-pointer"
        >
          <option value="todos">Todos os Status</option>
          <option value="ATIVO">Ativos</option>
          <option value="RENOVADO">Renovados</option>
          <option value="CANCELADO">Cancelados</option>
        </select>

        <Button
          variant="outline"
          size="sm"
          className="gap-1.5 h-10 px-4 text-xs xl:text-[13px] text-fg-secondary ml-auto cursor-pointer"
          onClick={onRefresh}
          disabled={isRefreshing}
        >
          <RefreshCw size={14} className={isRefreshing ? 'animate-spin' : ''} />
          <span>Atualizar</span>
        </Button>
      </div>

      {/* Table */}
      {isLoading ? (
        <div className="flex items-center justify-center py-20">
          <div className="animate-spin h-8 w-8 border-2 border-accent-9 border-t-transparent rounded-full" />
        </div>
      ) : paginatedContratos.length === 0 ? (
        <div className="text-center py-16">
          <ShieldCheck size={40} className="mx-auto text-fg-muted/40 mb-3" />
          <p className="text-sm font-semibold text-fg-muted">Nenhum contrato de licença encontrado</p>
          <p className="text-xs text-fg-muted mt-1">
            {searchTerm || statusFilter !== 'todos'
              ? 'Ajuste os filtros de pesquisa.'
              : 'Os contratos de licenciamento são gerados automaticamente ao aprovar e confirmar vendas com produtos licenciados.'}
          </p>
        </div>
      ) : (
        <>
          <div className="overflow-x-auto rounded-3 border border-border">
            <table className="w-full text-left text-xs xl:text-[13px]">
              <thead className="bg-brand-50 border-b border-border text-fg-muted font-semibold uppercase tracking-wider text-[11px] xl:text-xs">
                <tr>
                  <th className="px-3.5 py-3">Nº Contrato</th>
                  <th className="px-3.5 py-3">Cliente</th>
                  <th className="px-3.5 py-3">Produto / Software</th>
                  <th className="px-2.5 py-3 text-center">Qtd</th>
                  <th className="px-3 py-3 text-center hidden md:table-cell">Venda Origem</th>
                  <th className="px-3 py-3 text-center hidden lg:table-cell">Data Ativação</th>
                  <th className="px-3 py-3 text-center">Prazo</th>
                  <th className="px-3.5 py-3">Vencimento & Situação</th>
                  <th className="px-3 py-3 text-center">Status</th>
                  <th className="px-3 py-3 text-center w-24">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {paginatedContratos.map((c) => {
                  const statusBadge = STATUS_BADGES[c.status] || STATUS_BADGES.ATIVO;
                  const StatusIcon = statusBadge.icon;

                  return (
                    <tr
                      key={c.id}
                      className="hover:bg-brand-50/60 transition-colors"
                    >
                      {/* Nº Contrato */}
                      <td className="px-3.5 py-2.5 font-bold font-mono text-fg-primary whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <div className="flex h-6 w-6 items-center justify-center rounded-2 bg-purple-500/10 text-purple-600 dark:text-purple-400 shrink-0">
                            <ShieldCheck size={13} />
                          </div>
                          #{String(c.codigo).padStart(4, '0')}
                        </div>
                      </td>

                      {/* Cliente */}
                      <td className="px-3.5 py-2.5 font-bold text-fg-primary max-w-[200px] truncate">
                        {c.clienteNome || '—'}
                      </td>

                      {/* Produto / Licença */}
                      <td className="px-3.5 py-2.5">
                        <div className="font-semibold text-fg-primary">{c.produtoDescricao}</div>
                        {c.produtoCodigo && (
                          <div className="text-[11px] text-fg-muted font-mono">Cód #{c.produtoCodigo}</div>
                        )}
                      </td>

                      {/* Qtd */}
                      <td className="px-2.5 py-2.5 text-center font-mono font-bold text-fg-secondary">
                        {c.quantidade}
                      </td>

                      {/* Venda Origem */}
                      <td className="px-3 py-2.5 text-center hidden md:table-cell">
                        {c.vendaNumero ? (
                          <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[11px] font-bold bg-accent-9/10 text-accent-9">
                            #{String(c.vendaNumero).padStart(4, '0')}
                          </span>
                        ) : (
                          <span className="text-fg-muted text-[11px]">—</span>
                        )}
                      </td>

                      {/* Data Ativação */}
                      <td className="px-3 py-2.5 text-center font-medium text-fg-secondary text-[11px] xl:text-xs hidden lg:table-cell whitespace-nowrap">
                        {formatDate(c.dataInicio)}
                      </td>

                      {/* Prazo */}
                      <td className="px-3 py-2.5 text-center whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold bg-brand-100 text-fg-secondary">
                          <Clock size={11} />
                          {formatarPrazoLicenca(c.prazoLicencaValor, c.prazoLicencaUnidade)}
                        </span>
                      </td>

                      {/* Vencimento & Situação */}
                      <td className="px-3.5 py-2.5 whitespace-nowrap">
                        <div className="flex flex-col gap-0.5">
                          <div className="flex items-center gap-1 font-bold text-fg-primary font-mono text-xs">
                            <Calendar size={12} className="text-fg-muted" />
                            {formatDate(c.dataVencimento)}
                          </div>
                          <div>{getExpirationBadge(c)}</div>
                        </div>
                      </td>

                      {/* Status */}
                      <td className="px-3 py-2.5 text-center whitespace-nowrap">
                        <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${statusBadge.className}`}>
                          <StatusIcon size={12} />
                          {statusBadge.label}
                        </span>
                      </td>

                      {/* Ações */}
                      <td className="px-3 py-2.5 text-center">
                        <div className="flex items-center justify-center gap-1">
                          {/* Editar direto */}
                          <button
                            onClick={() => onEditContrato(c)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-2 border border-border/80 bg-surface text-fg-secondary hover:bg-brand-100 hover:text-fg-primary transition-colors cursor-pointer"
                            title="Editar Contrato"
                          >
                            <Edit2 size={13} />
                          </button>

                          {/* Dropdown de Ações */}
                          <div className="relative inline-block" ref={openActionId === c.id ? dropdownRef : undefined}>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                if (openActionId === c.id) {
                                  setOpenActionId(null);
                                  setDropdownPos(null);
                                } else {
                                  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                                  setDropdownPos({ top: rect.bottom + 4, left: rect.right - 180 });
                                  setOpenActionId(c.id);
                                }
                              }}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-2 border border-border/80 bg-surface text-fg-secondary hover:bg-brand-100 hover:text-fg-primary transition-colors cursor-pointer"
                              title="Mais opções"
                            >
                              <ChevronDown size={13} />
                            </button>

                            {openActionId === c.id && dropdownPos && (
                              <div
                                className="fixed z-50 w-48 rounded-3 border border-border bg-surface shadow-lg py-1 animate-in fade-in zoom-in-95 duration-100 text-left"
                                style={{ top: dropdownPos.top, left: dropdownPos.left }}
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  onClick={() => {
                                    setOpenActionId(null);
                                    setDropdownPos(null);
                                    onEditContrato(c);
                                  }}
                                  className="w-full flex items-center gap-2 px-3 py-2 text-xs xl:text-[13px] text-fg-primary hover:bg-brand-100 transition-colors cursor-pointer"
                                >
                                  <Edit2 size={13} /> Editar Detalhes
                                </button>

                                <div className="border-t border-border/60 my-1" />

                                {c.status !== 'RENOVADO' && (
                                  <button
                                    onClick={() => {
                                      setOpenActionId(null);
                                      setDropdownPos(null);
                                      onChangeStatus(c.id, 'RENOVADO');
                                    }}
                                    className="w-full flex items-center gap-2 px-3 py-2 text-xs xl:text-[13px] text-sky-600 hover:bg-sky-500/10 transition-colors cursor-pointer font-medium"
                                  >
                                    <RotateCw size={13} /> Marcar como Renovado
                                  </button>
                                )}

                                {c.status !== 'ATIVO' && (
                                  <button
                                    onClick={() => {
                                      setOpenActionId(null);
                                      setDropdownPos(null);
                                      onChangeStatus(c.id, 'ATIVO');
                                    }}
                                    className="w-full flex items-center gap-2 px-3 py-2 text-xs xl:text-[13px] text-emerald-600 hover:bg-emerald-500/10 transition-colors cursor-pointer font-medium"
                                  >
                                    <CheckCircle2 size={13} /> Reativar Contrato
                                  </button>
                                )}

                                {c.status !== 'CANCELADO' && (
                                  <button
                                    onClick={() => {
                                      setOpenActionId(null);
                                      setDropdownPos(null);
                                      onChangeStatus(c.id, 'CANCELADO');
                                    }}
                                    className="w-full flex items-center gap-2 px-3 py-2 text-xs xl:text-[13px] text-rose-600 hover:bg-rose-500/10 transition-colors cursor-pointer font-medium"
                                  >
                                    <Ban size={13} /> Cancelar Contrato
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="mt-5 flex items-center justify-between">
              <span className="text-xs text-fg-muted">
                Exibindo {(currentPage - 1) * PAGE_SIZE + 1} – {Math.min(currentPage * PAGE_SIZE, filteredContratos.length)} de {filteredContratos.length}
              </span>
              <PremiumRibbon
                activePage={currentPage}
                totalPages={totalPages}
                onPageChange={setCurrentPage}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}
