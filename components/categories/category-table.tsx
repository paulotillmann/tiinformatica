'use client';

import * as React from 'react';
import {
  Tag,
  Search,
  Download,
  CheckCircle2,
  RefreshCw,
  Edit2,
  Ban,
  Plus,
  Clock,
  Database,
  UserCheck,
} from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import type { CategoriaProduto } from '@/db/schema/produtos';
import { formatarPrazoLicenca } from '@/lib/utils/licenca';
import PremiumRibbon from '@/components/shadcn-space/pagination/pagination-02';

export interface CategoryTableProps {
  categories: CategoriaProduto[];
  isLoading: boolean;
  isRefreshing: boolean;
  onRefresh: () => void;
  onNewCategory: () => void;
  onEditCategory: (cat: CategoriaProduto) => void;
  onInactivateCategory: (cat: CategoriaProduto) => void;
}

export function CategoryTable({
  categories,
  isLoading,
  isRefreshing,
  onRefresh,
  onNewCategory,
  onEditCategory,
  onInactivateCategory,
}: CategoryTableProps) {
  const [searchTerm, setSearchTerm] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState<'todos' | 'ativos' | 'inativos'>('todos');
  const [prazoFilter, setPrazoFilter] = React.useState<string>('todos');

  const [currentPage, setCurrentPage] = React.useState(1);
  const PAGE_SIZE = 20;

  React.useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, statusFilter, prazoFilter]);

  // Filtragem
  const filteredCategories = React.useMemo(() => {
    const searchLower = searchTerm.toLowerCase().trim();
    return categories.filter((c) => {
      const matchesSearch =
        !searchLower ||
        c.nome.toLowerCase().includes(searchLower) ||
        (c.descricao && c.descricao.toLowerCase().includes(searchLower)) ||
        String(c.codigo).includes(searchLower);

      const matchesStatus =
        statusFilter === 'todos' ||
        (statusFilter === 'ativos' && c.ativo) ||
        (statusFilter === 'inativos' && !c.ativo);

      let matchesPrazo = true;
      if (prazoFilter === 'com_prazo') {
        matchesPrazo = !!(c.prazoLicencaValor && c.prazoLicencaUnidade);
      } else if (prazoFilter === 'sem_prazo') {
        matchesPrazo = !c.prazoLicencaValor || !c.prazoLicencaUnidade;
      } else if (prazoFilter !== 'todos') {
        const [valStr, unitStr] = prazoFilter.split('_');
        matchesPrazo =
          c.prazoLicencaValor === parseInt(valStr, 10) &&
          c.prazoLicencaUnidade === unitStr;
      }

      return matchesSearch && matchesStatus && matchesPrazo;
    });
  }, [categories, searchTerm, statusFilter, prazoFilter]);

  const totalPages = Math.ceil(filteredCategories.length / PAGE_SIZE) || 1;
  const paginatedCategories = React.useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filteredCategories.slice(start, start + PAGE_SIZE);
  }, [filteredCategories, currentPage]);

  // Exportar CSV
  const handleExportCSV = () => {
    if (filteredCategories.length === 0) return;
    const headers = ['Codigo', 'Nome', 'Descricao', 'Prazo_Licenca', 'Status'];
    const rows = filteredCategories.map((c) => [
      c.codigo,
      `"${c.nome.replace(/"/g, '""')}"`,
      `"${(c.descricao || '').replace(/"/g, '""')}"`,
      `"${formatarPrazoLicenca(c.prazoLicencaValor, c.prazoLicencaUnidade)}"`,
      c.ativo ? 'Ativo' : 'Inativo',
    ]);

    const csvContent =
      'data:text/csv;charset=utf-8,' +
      [headers.join(','), ...rows.map((e) => e.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `categorias_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="space-y-4">
      {/* Header Controls Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 sm:p-4 rounded-4 bg-brand-50 border border-border">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-3 bg-brand-200 text-fg-primary">
            <Tag size={20} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="font-display text-sm sm:text-base font-bold text-fg-primary">
                Cadastro Geral de Categorias
              </h3>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                <Database size={10} />
                Supabase
              </span>
            </div>
            <p className="text-xs text-fg-muted mt-0.5">
              Classificação de itens, linhas de produtos e parametrização de prazos de vencimento de licença.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap">
          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading || isRefreshing}
            className="inline-flex items-center gap-1.5 rounded-3 border border-border bg-surface px-3 py-2 text-xs font-semibold text-fg-secondary hover:bg-brand-100 transition-colors disabled:opacity-50 cursor-pointer h-9"
          >
            <RefreshCw size={13} className={cn(isRefreshing && 'animate-spin text-accent-9')} />
            <span>{isRefreshing ? 'Atualizando...' : 'Atualizar'}</span>
          </button>
          <button
            type="button"
            onClick={handleExportCSV}
            disabled={filteredCategories.length === 0}
            className="inline-flex items-center gap-1.5 rounded-3 border border-border bg-surface px-3 py-2 text-xs font-semibold text-fg-secondary hover:bg-brand-100 transition-colors disabled:opacity-50 cursor-pointer h-9"
          >
            <Download size={13} />
            <span>Exportar CSV</span>
          </button>
          <button
            type="button"
            onClick={onNewCategory}
            className="relative group inline-flex items-center gap-1.5 rounded-3 bg-gradient-to-r from-[#0a0f1d] via-[#111827] to-[#0a0f1d] px-4 text-xs font-semibold text-white border border-slate-800 shadow-md shadow-slate-950/20 hover:border-sky-500/50 hover:shadow-[0_0_20px_rgba(0,229,255,0.2)] active:scale-[0.99] transition-all cursor-pointer h-9"
          >
            <Plus size={14} />
            <span>Nova Categoria</span>
          </button>
        </div>
      </div>

      {/* Search & Filter */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[240px] max-w-md">
          <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-fg-muted" />
          <input
            type="text"
            placeholder="Buscar por nome, código ou descrição..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="h-10 w-full rounded-3 border border-border bg-surface pl-10 pr-3 text-xs lg:text-[13px] text-fg-primary placeholder:text-fg-muted focus:border-accent-9 focus:ring-1 focus:ring-accent-9"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={prazoFilter}
            onChange={(e) => setPrazoFilter(e.target.value)}
            className="h-10 rounded-3 border border-border bg-surface px-3 text-xs lg:text-[13px] text-fg-primary focus:border-accent-9"
          >
            <option value="todos">Todos os Prazos ({categories.length})</option>
            <option value="com_prazo">Com Prazo Definido</option>
            <option value="sem_prazo">Sem Prazo de Licença</option>
            <option value="2_DIAS">2 dias</option>
            <option value="12_MESES">12 meses</option>
            <option value="24_MESES">24 meses</option>
            <option value="36_MESES">36 meses</option>
            <option value="48_MESES">48 meses</option>
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'todos' | 'ativos' | 'inativos')}
            className="h-10 rounded-3 border border-border bg-surface px-3 text-xs lg:text-[13px] text-fg-primary focus:border-accent-9"
          >
            <option value="todos">Todos os Status</option>
            <option value="ativos">Apenas Ativos</option>
            <option value="inativos">Apenas Inativos</option>
          </select>
        </div>
      </div>

      {/* Grid Table */}
      <div className="overflow-x-auto rounded-4 border border-border bg-surface shadow-xs">
        <table className="w-full text-left text-xs xl:text-[13px]">
          <thead>
            <tr className="border-b border-border/70 bg-surface-subtle text-[11px] lg:text-xs font-bold uppercase tracking-wider text-fg-muted">
              <th className="py-2.5 px-3 w-14 font-bold text-fg-muted">Cód</th>
              <th className="py-2.5 px-3 font-bold text-fg-muted">Nome da Categoria</th>
              <th className="py-2.5 px-3 font-bold text-fg-muted hidden md:table-cell">Descrição / Linha</th>
              <th className="py-2.5 px-3 font-bold text-fg-muted">Prazo de Licença</th>
              <th className="py-2.5 px-3 font-bold text-fg-muted text-center">Status</th>
              <th className="py-2.5 px-3 font-bold text-fg-muted text-right w-20">Ações</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/40">
            {isLoading ? (
              Array.from({ length: 6 }).map((_, idx) => (
                <tr key={idx} className="animate-pulse">
                  <td className="py-3 px-3"><div className="h-3.5 w-10 bg-brand-200/60 rounded" /></td>
                  <td className="py-3 px-3"><div className="h-3.5 w-52 bg-brand-200/60 rounded mb-1" /><div className="h-2.5 w-20 bg-brand-200/40 rounded" /></td>
                  <td className="py-3 px-3 hidden md:table-cell"><div className="h-3.5 w-44 bg-brand-200/60 rounded" /></td>
                  <td className="py-3 px-3"><div className="h-3.5 w-24 bg-brand-200/60 rounded" /></td>
                  <td className="py-3 px-3 text-center"><div className="h-4 w-14 bg-brand-200/60 rounded-full mx-auto" /></td>
                  <td className="py-3 px-3 text-right"><div className="h-6 w-14 bg-brand-200/60 rounded ml-auto" /></td>
                </tr>
              ))
            ) : paginatedCategories.length > 0 ? (
              paginatedCategories.map((cat) => {
                const hasPrazo = cat.prazoLicencaValor && cat.prazoLicencaUnidade;

                return (
                  <tr key={cat.id} className="hover:bg-brand-50/80 transition-colors group">
                    <td className="py-2.5 px-3 font-mono font-bold text-xs text-fg-muted whitespace-nowrap">
                      #{cat.codigo}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-2.5">
                        <div className="flex h-7 w-7 items-center justify-center rounded-2 bg-accent-9/10 text-accent-9 shrink-0">
                          <Tag size={14} />
                        </div>
                        <div className="min-w-0">
                          <span className="font-bold text-fg-primary text-xs xl:text-[13px] uppercase truncate block max-w-[320px]">
                            {cat.nome}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td className="py-2.5 px-3 hidden md:table-cell text-fg-muted max-w-xs truncate text-xs">
                      {cat.descricao ? (
                        <span className="uppercase">{cat.descricao}</span>
                      ) : (
                        <span className="text-fg-muted/60 italic">—</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      {hasPrazo ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-purple-500/10 px-2.5 py-0.5 text-[11px] font-bold text-purple-700 dark:text-purple-300 border border-purple-500/20">
                          <Clock size={11} />
                          {formatarPrazoLicenca(cat.prazoLicencaValor, cat.prazoLicencaUnidade)}
                        </span>
                      ) : (
                        <span className="text-fg-muted italic text-[11px]">Sem prazo</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-center whitespace-nowrap">
                      {cat.ativo ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                          <CheckCircle2 size={11} /> Ativo
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/10 px-2 py-0.5 text-[11px] font-bold text-rose-600 dark:text-rose-400">
                          <Ban size={11} /> Inativo
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => onEditCategory(cat)}
                          className="flex h-7 w-7 items-center justify-center rounded-2 text-fg-secondary hover:text-accent-9 hover:bg-brand-100 transition-colors cursor-pointer"
                          title="Editar Categoria"
                        >
                          <Edit2 size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => onInactivateCategory(cat)}
                          className={cn(
                            'flex h-7 w-7 items-center justify-center rounded-2 transition-colors cursor-pointer',
                            cat.ativo
                              ? 'text-rose-600 hover:bg-rose-500/10'
                              : 'text-emerald-600 hover:bg-emerald-500/10'
                          )}
                          title={cat.ativo ? 'Inativar Categoria' : 'Reativar Categoria'}
                        >
                          {cat.ativo ? <Ban size={13} /> : <UserCheck size={13} />}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            ) : (
              <tr>
                <td colSpan={6} className="py-12 text-center text-xs text-fg-muted">
                  <div className="flex flex-col items-center justify-center gap-2">
                    <Tag size={32} className="text-fg-muted/40" />
                    <p className="font-semibold text-fg-primary text-sm">Nenhuma categoria encontrada</p>
                    <p className="text-xs text-fg-muted">
                      Tente ajustar os filtros ou clique em &quot;Nova Categoria&quot; para cadastrar.
                    </p>
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div className="flex justify-end py-2">
          <PremiumRibbon
            activePage={currentPage}
            totalPages={totalPages}
            onPageChange={(page) => setCurrentPage(page)}
          />
        </div>
      )}

      <div className="flex flex-col sm:flex-row items-center justify-between text-xs text-fg-muted pt-2 border-t border-border/50 gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span>
            Exibindo <strong>{paginatedCategories.length}</strong> de{' '}
            <strong>{filteredCategories.length}</strong> categorias filtradas (Total:{' '}
            <strong>{categories.length}</strong>)
          </span>
          <span className="inline-block h-1 w-1 rounded-full bg-border" />
          <span>
            Página <strong>{currentPage}</strong> de <strong>{totalPages}</strong> (20 por página)
          </span>
          <span className="inline-block h-1 w-1 rounded-full bg-border" />
          <span>
            Fonte: <code>public.categorias_produto</code>
          </span>
        </div>
        <span>
          Ordenação: <strong>Alfabética (A-Z)</strong>
        </span>
      </div>
    </div>
  );
}
