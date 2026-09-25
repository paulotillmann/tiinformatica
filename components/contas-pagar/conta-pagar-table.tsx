'use client';

import * as React from 'react';
import {
  ArrowUpCircle,
  Search,
  Download,
  RefreshCw,
  Plus,
  CheckCircle2,
  AlertCircle,
  Clock,
  XCircle,
  Ban,
  Edit2,
  CreditCard,
  Building2,
  Tag,
  Barcode,
  ShoppingCart,
  Eye,
} from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import type { ContaPagarRow } from '@/components/contas-pagar/types';
import PremiumRibbon from '@/components/shadcn-space/pagination/pagination-02';
import { MonthPicker } from '@/components/dashboard/month-picker';

export interface ContaPagarTableProps {
  contas: ContaPagarRow[];
  totalGeralContas?: number;
  isLoading: boolean;
  isRefreshing: boolean;
  onRefresh: () => void;
  onNewConta: () => void;
  onEditConta: (conta: ContaPagarRow) => void;
  onLiquidarConta: (conta: ContaPagarRow) => void;
  onCancelarConta: (conta: ContaPagarRow) => void;
  onViewItens?: (conta: ContaPagarRow) => void;
  selectedYear?: number;
  selectedMonth?: number | null;
  onSelectMonth?: (year: number, month: number | null) => void;
}

const STATUS_CONFIG: Record<string, { label: string; icon: React.ElementType; color: string; bgColor: string }> = {
  A_VENCER: { label: 'A Vencer', icon: Clock, color: 'text-sky-600 dark:text-sky-400', bgColor: 'bg-sky-500/10' },
  VENCIDO: { label: 'Vencido', icon: AlertCircle, color: 'text-rose-600 dark:text-rose-400', bgColor: 'bg-rose-500/10' },
  ABERTO: { label: 'Aberto', icon: Clock, color: 'text-amber-600 dark:text-amber-400', bgColor: 'bg-amber-500/10' },
  LIQUIDADO: { label: 'Liquidado', icon: CheckCircle2, color: 'text-emerald-600 dark:text-emerald-400', bgColor: 'bg-emerald-500/10' },
  LIQUIDADO_PARCIAL: { label: 'Parcial', icon: CreditCard, color: 'text-violet-600 dark:text-violet-400', bgColor: 'bg-violet-500/10' },
  CANCELADO: { label: 'Cancelado', icon: XCircle, color: 'text-gray-500 dark:text-gray-400', bgColor: 'bg-gray-500/10' },
};

function formatCurrency(val: string | number | null | undefined): string {
  const num = parseFloat(String(val || '0'));
  return num.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatDate(val: string | Date | null | undefined): string {
  if (!val) return '-';
  if (val instanceof Date) return val.toLocaleDateString('pt-BR');
  if (typeof val === 'string') {
    if (val.includes('T')) {
      const d = new Date(val);
      return isNaN(d.getTime()) ? val : d.toLocaleDateString('pt-BR');
    }
    const d = new Date(val + 'T12:00:00');
    return isNaN(d.getTime()) ? val : d.toLocaleDateString('pt-BR');
  }
  return '-';
}

export function ContaPagarTable({
  contas,
  totalGeralContas,
  isLoading,
  isRefreshing,
  onRefresh,
  onNewConta,
  onEditConta,
  onLiquidarConta,
  onCancelarConta,
  onViewItens,
  selectedYear,
  selectedMonth,
  onSelectMonth,
}: ContaPagarTableProps) {
  const [searchTerm, setSearchTerm] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState<string>('todos');
  const [categoriaFilter, setCategoriaFilter] = React.useState<string>('todos');
  const [currentPage, setCurrentPage] = React.useState(1);
  const PAGE_SIZE = 20;

  React.useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, statusFilter, categoriaFilter, selectedYear, selectedMonth]);

  // Lista única de categorias presentes nos dados para filtro dinâmico
  const categoriasDisponiveis = React.useMemo(() => {
    const set = new Set<string>();
    contas.forEach((c) => {
      if (c.categoria) set.add(c.categoria);
    });
    return Array.from(set);
  }, [contas]);

  // Filtragem
  const filteredContas = React.useMemo(() => {
    const searchLower = searchTerm.toLowerCase().trim();
    return contas.filter((c) => {
      const matchesSearch =
        !searchLower ||
        c.documento.toLowerCase().includes(searchLower) ||
        (c.fornecedorNome && c.fornecedorNome.toLowerCase().includes(searchLower)) ||
        (c.formaPagamentoNome && c.formaPagamentoNome.toLowerCase().includes(searchLower)) ||
        (c.codigoBarras && c.codigoBarras.includes(searchLower)) ||
        (c.categoria && c.categoria.toLowerCase().includes(searchLower)) ||
        String(c.numero).includes(searchLower);

      let matchesStatus = true;
      if (statusFilter !== 'todos') {
        if (statusFilter === 'A_VENCER' || statusFilter === 'VENCIDO') {
          matchesStatus = c.statusVisual === statusFilter;
        } else {
          matchesStatus = c.status === statusFilter;
        }
      }

      let matchesCategoria = true;
      if (categoriaFilter !== 'todos') {
        matchesCategoria = c.categoria === categoriaFilter;
      }

      return matchesSearch && matchesStatus && matchesCategoria;
    });
  }, [contas, searchTerm, statusFilter, categoriaFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredContas.length / PAGE_SIZE));

  React.useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages);
  }, [currentPage, totalPages]);

  const paginatedContas = React.useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filteredContas.slice(start, start + PAGE_SIZE);
  }, [filteredContas, currentPage]);

  // Export CSV com acentuação corrigida e UTF-8 BOM
  const handleExportCSV = () => {
    if (filteredContas.length === 0) return;

    const headers = [
      'Numero', 'Documento', 'Parcela', 'Favorecido_Fornecedor', 'Emissao', 'Vencimento',
      'Forma_Pagamento', 'Valor_Original', 'Valor_Pago', 'Saldo_Devedor',
      'Status', 'Categoria', 'Centro_Custo', 'Codigo_Barras', 'Chave_PIX',
    ];

    const rows = filteredContas.map((c) => [
      c.numero,
      `"${c.documento}"`,
      `${c.parcela}/${c.totalParcelas}`,
      `"${(c.fornecedorNome || '').replace(/"/g, '""')}"`,
      formatDate(c.dataEmissao),
      c.dataVencimento || '',
      `"${(c.formaPagamentoNome || '').replace(/"/g, '""')}"`,
      c.valorOriginal || '0',
      c.valorPago || '0',
      c.saldoDevedor || '0',
      c.statusVisual || c.status,
      `"${(c.categoria || '').replace(/"/g, '""')}"`,
      `"${(c.centroCusto || '').replace(/"/g, '""')}"`,
      `"${(c.codigoBarras || '').replace(/"/g, '""')}"`,
      `"${(c.chavePix || '').replace(/"/g, '""')}"`,
    ]);

    const csvContent =
      'data:text/csv;charset=utf-8,\uFEFF' +
      [headers.join(';'), ...rows.map((e) => e.join(';'))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `contas_pagar_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="space-y-4.5">
      {/* Header Controls Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4.5 rounded-4 bg-brand-50 border border-border">
        <div className="flex items-center gap-3.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-3 bg-amber-500/15 text-amber-600">
            <ArrowUpCircle size={22} />
          </div>
          <div>
            <h3 className="font-display text-sm lg:text-base font-bold text-fg-primary">
              Títulos a Pagar
            </h3>
            <p className="text-xs lg:text-sm text-fg-muted mt-0.5">
              Faturas de fornecedores, despesas fixas, tributos e parcelamentos.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap">
          {onSelectMonth && selectedYear !== undefined && (
            <MonthPicker
              year={selectedYear}
              month={selectedMonth ?? null}
              onSelect={onSelectMonth}
            />
          )}

          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading || isRefreshing}
            className="inline-flex items-center gap-2 h-10 rounded-3 border border-border bg-surface px-3.5 text-xs lg:text-sm font-semibold text-fg-secondary hover:bg-brand-100 transition-colors disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw size={14} className={cn(isRefreshing && 'animate-spin text-accent-9')} />
            <span>{isRefreshing ? 'Atualizando...' : 'Atualizar'}</span>
          </button>

          <button
            type="button"
            onClick={handleExportCSV}
            disabled={filteredContas.length === 0}
            className="inline-flex items-center gap-2 h-10 rounded-3 border border-border bg-surface px-3.5 text-xs lg:text-sm font-semibold text-fg-secondary hover:bg-brand-100 transition-colors disabled:opacity-50 cursor-pointer"
          >
            <Download size={14} />
            <span>Exportar CSV</span>
          </button>

          <button
            type="button"
            onClick={onNewConta}
            className="relative group inline-flex items-center gap-2 h-10 rounded-3 bg-gradient-to-r from-[#0a0f1d] via-[#111827] to-[#0a0f1d] px-4.5 text-xs lg:text-sm font-semibold text-white border border-slate-800 shadow-md shadow-slate-950/20 hover:border-sky-500/50 hover:shadow-[0_0_20px_rgba(0,229,255,0.2)] active:scale-[0.99] transition-all cursor-pointer"
          >
            <Plus size={16} />
            <span>Novo Título a Pagar</span>
          </button>
        </div>
      </div>

      {/* Search & Filter Dropdowns */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[260px] max-w-lg">
          <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-fg-muted" />
          <input
            type="text"
            placeholder="Buscar por documento, favorecido, categoria ou código de barras..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="h-10 w-full rounded-3 border border-border bg-surface pl-9.5 pr-3.5 text-xs lg:text-sm text-fg-primary placeholder:text-fg-muted focus:border-accent-9 focus:ring-1 focus:ring-accent-9"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Status */}
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-10 rounded-3 border border-border bg-surface px-3 text-xs lg:text-sm text-fg-primary focus:border-accent-9 font-medium"
          >
            <option value="todos">Todos os Status</option>
            <option value="A_VENCER">A Vencer</option>
            <option value="VENCIDO">Vencidos</option>
            <option value="ABERTO">Abertos</option>
            <option value="LIQUIDADO">Liquidados / Pagos</option>
            <option value="LIQUIDADO_PARCIAL">Liquidados Parcial</option>
            <option value="CANCELADO">Cancelados</option>
          </select>

          {/* Categoria */}
          <select
            value={categoriaFilter}
            onChange={(e) => setCategoriaFilter(e.target.value)}
            className="h-10 rounded-3 border border-border bg-surface px-3 text-xs lg:text-sm text-fg-primary focus:border-accent-9 font-medium"
          >
            <option value="todos">Todas as Categorias</option>
            {categoriasDisponiveis.map((cat) => (
              <option key={cat} value={cat}>{cat}</option>
            ))}
          </select>
        </div>
      </div>

      {/* Grid Table */}
      <div className="overflow-x-auto rounded-4 border border-border bg-surface shadow-sm">
        <table className="w-full text-left">
          <thead>
            <tr className="border-b border-border/70 bg-surface-subtle text-[11px] xl:text-xs font-bold uppercase tracking-wider text-fg-muted whitespace-nowrap">
              <th className="py-2 px-2 xl:py-2.5 xl:px-3 text-fg-muted">Documento</th>
              <th className="py-2 px-2 xl:py-2.5 xl:px-3 text-fg-muted">Favorecido / Fornecedor</th>
              <th className="py-2 px-2 xl:py-2.5 xl:px-3 text-fg-muted">Categoria</th>
              <th className="py-2 px-2 xl:py-2.5 xl:px-3 text-fg-muted">Vencimento</th>
              <th className="hidden 2xl:table-cell py-2 px-2 xl:py-2.5 xl:px-3 text-fg-muted">Forma Pgto</th>
              <th className="py-2 px-2 xl:py-2.5 xl:px-3 text-fg-muted text-right">Valor Original</th>
              <th className="hidden xl:table-cell py-2 px-2 xl:py-2.5 xl:px-3 text-fg-muted text-right">Valor Pago</th>
              <th className="py-2 px-2 xl:py-2.5 xl:px-3 text-fg-muted text-right">Saldo</th>
              <th className="py-2 px-2 xl:py-2.5 xl:px-3 text-fg-muted text-center">Itens</th>
              <th className="py-2 px-2 xl:py-2.5 xl:px-3 text-fg-muted text-center">Status</th>
              <th className="py-2 px-2 xl:py-2.5 xl:px-3 text-fg-muted text-right">Ações</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/40">
            {isLoading ? (
              Array.from({ length: 6 }).map((_, idx) => (
                <tr key={idx} className="animate-pulse">
                  <td className="py-2 px-2 xl:py-2.5 xl:px-3"><div className="h-4 w-24 bg-brand-200/60 rounded" /></td>
                  <td className="py-2 px-2 xl:py-2.5 xl:px-3"><div className="h-4 w-32 bg-brand-200/60 rounded" /></td>
                  <td className="py-2 px-2 xl:py-2.5 xl:px-3"><div className="h-4 w-20 bg-brand-200/60 rounded" /></td>
                  <td className="py-2 px-2 xl:py-2.5 xl:px-3"><div className="h-4 w-20 bg-brand-200/60 rounded" /></td>
                  <td className="hidden 2xl:table-cell py-2 px-2 xl:py-2.5 xl:px-3"><div className="h-4 w-16 bg-brand-200/60 rounded" /></td>
                  <td className="py-2 px-2 xl:py-2.5 xl:px-3 text-right"><div className="h-4 w-16 bg-brand-200/60 rounded ml-auto" /></td>
                  <td className="hidden xl:table-cell py-2 px-2 xl:py-2.5 xl:px-3 text-right"><div className="h-4 w-16 bg-brand-200/60 rounded ml-auto" /></td>
                  <td className="py-2 px-2 xl:py-2.5 xl:px-3 text-right"><div className="h-4 w-16 bg-brand-200/60 rounded ml-auto" /></td>
                  <td className="py-2 px-2 xl:py-2.5 xl:px-3 text-center"><div className="h-5 w-10 bg-brand-200/60 rounded-full mx-auto" /></td>
                  <td className="py-2 px-2 xl:py-2.5 xl:px-3 text-center"><div className="h-5 w-14 bg-brand-200/60 rounded-full mx-auto" /></td>
                  <td className="py-2 px-2 xl:py-2.5 xl:px-3 text-right"><div className="h-5 w-16 bg-brand-200/60 rounded ml-auto" /></td>
                </tr>
              ))
            ) : paginatedContas.length > 0 ? (
              paginatedContas.map((conta) => {
                const sv = (conta.statusVisual || conta.status) as string;
                const config = STATUS_CONFIG[sv] || STATUS_CONFIG.ABERTO;
                const Icon = config.icon;
                const isActionable = conta.status === 'ABERTO' || conta.status === 'LIQUIDADO_PARCIAL';

                return (
                  <tr
                    key={conta.id}
                    className="hover:bg-brand-50/80 transition-colors group text-xs xl:text-[13px] whitespace-nowrap"
                  >
                    {/* Documento */}
                    <td className="py-2 px-2 xl:py-2.5 xl:px-3">
                      <div className="flex items-center gap-1.5 xl:gap-2">
                        <div className={`flex h-6 w-6 xl:h-6.5 xl:w-6.5 items-center justify-center rounded-2 ${config.bgColor} shrink-0`}>
                          <ArrowUpCircle size={13} className={config.color} />
                        </div>
                        <div className="min-w-0">
                          <span className="font-bold font-mono text-fg-primary text-xs xl:text-[13px] uppercase block leading-tight">
                            {conta.documento}
                          </span>
                          {conta.totalParcelas > 1 && (
                            <span className="text-[10px] xl:text-[11px] text-fg-muted font-medium block leading-tight">
                              Parc. {conta.parcela}/{conta.totalParcelas}
                            </span>
                          )}
                        </div>
                      </div>
                    </td>

                    {/* Favorecido / Fornecedor */}
                    <td className="py-2 px-2 xl:py-2.5 xl:px-3 font-bold text-fg-primary text-xs xl:text-[13px] uppercase max-w-[120px] md:max-w-[150px] xl:max-w-[200px] 2xl:max-w-[260px]">
                      {conta.fornecedorNome ? (
                        <span className="truncate block" title={conta.fornecedorNome}>
                          {conta.fornecedorNome}
                        </span>
                      ) : (
                        <span className="text-fg-muted font-normal italic text-[11px]">Não informado</span>
                      )}
                    </td>

                    {/* Categoria */}
                    <td className="py-2 px-2 xl:py-2.5 xl:px-3 text-fg-secondary text-[11px] xl:text-xs uppercase whitespace-nowrap max-w-[120px]">
                      <span className="inline-flex items-center gap-1 rounded bg-brand-100 px-1.5 py-0.5 text-fg-secondary font-medium truncate max-w-full" title={conta.categoria || 'Outros'}>
                        <Tag size={10} className="text-fg-muted shrink-0" />
                        <span className="truncate">{conta.categoria || 'Outros'}</span>
                      </span>
                    </td>

                    {/* Vencimento / Emissão Agrupados */}
                    <td className="py-2 px-2 xl:py-2.5 xl:px-3 whitespace-nowrap">
                      <span className={cn(
                        'text-[11.5px] xl:text-xs block leading-tight',
                        sv === 'VENCIDO' ? 'text-rose-600 font-bold' : 'text-fg-primary font-semibold',
                      )}>
                        {formatDate(conta.dataVencimento)}
                      </span>
                      <span className="text-[10px] xl:text-[10.5px] text-fg-muted font-normal block leading-tight">
                        Emis: {formatDate(conta.dataEmissao)}
                      </span>
                    </td>

                    {/* Forma Pagamento (Oculto em telas menores que 2xl) */}
                    <td className="hidden 2xl:table-cell py-2 px-2 xl:py-2.5 xl:px-3 text-fg-muted text-[11.5px] xl:text-xs uppercase whitespace-nowrap">
                      {conta.formaPagamentoNome || '-'}
                    </td>

                    {/* Valor Original */}
                    <td className="py-2 px-2 xl:py-2.5 xl:px-3 text-right font-mono font-bold text-fg-primary text-xs xl:text-[13px] whitespace-nowrap">
                      {formatCurrency(conta.valorOriginal)}
                    </td>

                    {/* Valor Pago (Oculto em telas menores que xl) */}
                    <td className="hidden xl:table-cell py-2 px-2 xl:py-2.5 xl:px-3 text-right font-mono text-fg-secondary text-xs xl:text-[13px] whitespace-nowrap">
                      {formatCurrency(conta.valorPago)}
                    </td>

                    {/* Saldo Devedor */}
                    <td className={cn(
                      "py-2 px-2 xl:py-2.5 xl:px-3 text-right font-mono font-bold text-xs xl:text-[13px] whitespace-nowrap",
                      parseFloat(String(conta.saldoDevedor || '0')) > 0 ? 'text-rose-600' : 'text-emerald-600'
                    )}>
                      <span className="block leading-tight">{formatCurrency(conta.saldoDevedor)}</span>
                      {parseFloat(String(conta.valorPago || '0')) > 0 && (
                        <span className="xl:hidden block text-[10px] text-fg-muted font-normal font-sans leading-tight">
                          Pago: {formatCurrency(conta.valorPago)}
                        </span>
                      )}
                    </td>

                    {/* Itens de Compra */}
                    <td className="py-2 px-2 xl:py-2.5 xl:px-3 text-center whitespace-nowrap">
                      {conta.temItens ? (
                        <button
                          type="button"
                          onClick={() => onViewItens?.(conta)}
                          className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-[11px] font-bold text-amber-600 hover:bg-amber-500/20 transition-colors cursor-pointer"
                          title="Ver itens de compra"
                        >
                          <ShoppingCart size={11} />
                          <span>Itens</span>
                        </button>
                      ) : (
                        <span className="text-fg-muted text-xs">—</span>
                      )}
                    </td>

                    {/* Status */}
                    <td className="py-2 px-2 xl:py-2.5 xl:px-3 text-center whitespace-nowrap">
                      <span className={`inline-flex items-center gap-1 rounded-full ${config.bgColor} px-2 py-0.5 text-[11px] font-bold ${config.color}`}>
                        <Icon size={11} />
                        {config.label}
                      </span>
                    </td>

                    {/* Ações (Ícones Rápidos com Tooltip) */}
                    <td className="py-2 px-2 xl:py-2.5 xl:px-3 text-right whitespace-nowrap">
                      <div className="flex items-center justify-end gap-1">
                        {isActionable && (
                          <button
                            type="button"
                            onClick={() => onLiquidarConta(conta)}
                            className="flex h-7 w-7 items-center justify-center rounded-2 bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/20 transition-colors cursor-pointer"
                            title="Pagar / Liquidar Título"
                          >
                            <CheckCircle2 size={14} />
                          </button>
                        )}
                        {conta.status === 'ABERTO' && (
                          <button
                            type="button"
                            onClick={() => onEditConta(conta)}
                            className="flex h-7 w-7 items-center justify-center rounded-2 bg-brand-100 text-fg-secondary hover:text-accent-9 hover:bg-brand-200 transition-colors cursor-pointer"
                            title="Editar Título a Pagar"
                          >
                            <Edit2 size={13} />
                          </button>
                        )}
                        {isActionable && (
                          <button
                            type="button"
                            onClick={() => onCancelarConta(conta)}
                            className="flex h-7 w-7 items-center justify-center rounded-2 bg-rose-500/10 text-rose-600 hover:bg-rose-500/20 transition-colors cursor-pointer"
                            title="Cancelar Título a Pagar"
                          >
                            <Ban size={13} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            ) : (
              <tr>
                <td colSpan={11} className="py-12 text-center text-xs lg:text-sm text-fg-muted">
                  <div className="flex flex-col items-center justify-center gap-2">
                    <ArrowUpCircle size={36} className="text-fg-muted/40" />
                    <p className="font-semibold text-fg-primary text-sm lg:text-base">Nenhum título a pagar encontrado</p>
                    <p className="text-xs lg:text-sm text-fg-muted">
                      Tente ajustar os filtros ou clique em &quot;Novo Título a Pagar&quot; para cadastrar.
                    </p>
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex justify-end py-2">
          <PremiumRibbon
            activePage={currentPage}
            totalPages={totalPages}
            onPageChange={(page) => setCurrentPage(page)}
          />
        </div>
      )}

      {/* Rodapé informativo */}
      <div className="flex flex-col sm:flex-row items-center justify-between text-xs lg:text-sm text-fg-muted pt-2.5 border-t border-border/50 gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span>
            Exibindo <strong>{paginatedContas.length}</strong> de <strong>{filteredContas.length}</strong> títulos filtrados (Total geral: <strong>{contas.length}</strong>)
          </span>
          <span className="inline-block h-1.5 w-1.5 rounded-full bg-border" />
          <span>
            Página <strong>{currentPage}</strong> de <strong>{totalPages}</strong> (20 por página)
          </span>
        </div>
        <div className="flex items-center gap-3">
          <span>Ordenação: <strong>Mais recentes primeiro</strong></span>
        </div>
      </div>
    </div>
  );
}
