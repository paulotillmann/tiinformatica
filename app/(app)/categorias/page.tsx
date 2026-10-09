'use client';

import * as React from 'react';
import {
  Tag,
  Plus,
  ArrowLeft,
  Clock,
  CheckCircle2,
  FolderTree,
} from 'lucide-react';
import { PageHeader } from '@/components/layout/page-header';
import { Button } from '@/components/ui/button';
import { CategoryTable } from '@/components/categories/category-table';
import { CategoryForm } from '@/components/categories/category-form';
import { InactivateCategoryModal } from '@/components/categories/inactivate-category-modal';
import type { CategoriaProduto } from '@/db/schema/produtos';
import type { ViewMode, CategoriaFormData, CategoriaKPIs } from '@/components/categories/types';
import {
  getCategoriasAction,
  createCategoriaAction,
  updateCategoriaAction,
  toggleStatusCategoriaAction,
} from '@/app/actions/produtos';
import { toast } from '@/lib/toast';

export default function CategoriasPage() {
  const [viewMode, setViewMode] = React.useState<ViewMode>('list');
  const [categories, setCategories] = React.useState<CategoriaProduto[]>([]);
  const [kpis, setKpis] = React.useState<CategoriaKPIs>({
    total: 0,
    ativas: 0,
    inativas: 0,
    comLicenca: 0,
  });
  const [isLoading, setIsLoading] = React.useState(true);
  const [isRefreshing, setIsRefreshing] = React.useState(false);

  const [editingCategory, setEditingCategory] = React.useState<CategoriaProduto | null>(null);
  const [inactivatingCategory, setInactivatingCategory] = React.useState<CategoriaProduto | null>(null);
  const [isInactivateModalOpen, setIsInactivateModalOpen] = React.useState(false);

  const loadData = React.useCallback(async (showRefreshing = false) => {
    if (showRefreshing) setIsRefreshing(true);
    else setIsLoading(true);

    try {
      const res = await getCategoriasAction();
      if (res.success && res.data) {
        setCategories(res.data);

        let ativas = 0;
        let inativas = 0;
        let comLicenca = 0;

        for (const c of res.data) {
          if (c.ativo) ativas++;
          else inativas++;

          if (c.prazoLicencaValor && c.prazoLicencaUnidade) comLicenca++;
        }

        setKpis({
          total: res.data.length,
          ativas,
          inativas,
          comLicenca,
        });
      } else {
        toast.error(res.error || 'Falha ao carregar categorias.');
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Erro inesperado.');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  React.useEffect(() => {
    loadData();
  }, [loadData]);

  const handleOpenCreate = () => {
    setEditingCategory(null);
    setViewMode('create');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenEdit = (cat: CategoriaProduto) => {
    setEditingCategory(cat);
    setViewMode('edit');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSaveCategory = async (formData: CategoriaFormData) => {
    let result: { success: boolean; error?: string };

    if (viewMode === 'edit' && editingCategory) {
      result = await updateCategoriaAction(editingCategory.id, formData);
    } else {
      result = await createCategoriaAction(formData);
    }

    if (result.success) {
      toast.success(
        viewMode === 'edit'
          ? 'Categoria atualizada com sucesso!'
          : 'Nova categoria cadastrada com sucesso!'
      );
      setViewMode('list');
      setEditingCategory(null);
      await loadData(true);
      return { success: true };
    } else {
      toast.error(result.error || 'Erro ao salvar categoria.');
      return { success: false, error: result.error };
    }
  };

  const handleOpenInactivate = (cat: CategoriaProduto) => {
    setInactivatingCategory(cat);
    setIsInactivateModalOpen(true);
  };

  const handleConfirmInactivate = async (categoriaId: string, novoStatus: boolean) => {
    const res = await toggleStatusCategoriaAction(categoriaId, novoStatus);
    if (res.success) {
      toast.success(
        novoStatus
          ? 'Categoria reativada com sucesso!'
          : 'Categoria inativada com sucesso.'
      );
      await loadData(true);
    } else {
      toast.error(res.error || 'Erro ao alterar status.');
    }
  };

  return (
    <div className="space-y-4 sm:space-y-4.5 animate-in fade-in duration-300">
      {/* Page Header */}
      <PageHeader
        title={
          viewMode === 'create'
            ? 'Nova Categoria'
            : viewMode === 'edit'
            ? 'Editar Categoria'
            : 'Categorias de Produtos'
        }
        subtitle={
          viewMode === 'create'
            ? 'Cadastro de nova categoria com regras de licenças'
            : viewMode === 'edit'
            ? `Edição de ${editingCategory?.nome}`
            : 'Classificação de itens, linhas de produtos e parametrização de prazos de vencimento de licença'
        }
        icon={Tag}
        badge={viewMode === 'create' ? 'Inclusão' : viewMode === 'edit' ? 'Edição' : 'Cadastros'}
        badgeVariant="accent"
        breadcrumbs={
          viewMode === 'list'
            ? [{ label: 'Início', href: '/dashboard' }, { label: 'Cadastros' }, { label: 'Categorias' }]
            : [
                { label: 'Início', href: '/dashboard' },
                { label: 'Cadastros' },
                { label: 'Categorias', href: '#' },
                { label: viewMode === 'create' ? 'Nova Categoria' : 'Editar Categoria' },
              ]
        }
        actions={
          viewMode === 'list' ? (
            <Button onClick={handleOpenCreate} className="gap-2 cursor-pointer">
              <Plus size={16} />
              <span>Nova Categoria</span>
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={() => {
                setViewMode('list');
                setEditingCategory(null);
              }}
              className="gap-2 cursor-pointer text-fg-secondary"
            >
              <ArrowLeft size={16} />
              <span>Voltar à Lista</span>
            </Button>
          )
        }
      />

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
        <div className="rounded-4 border border-border bg-surface p-4 xl:p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs xl:text-[13px] text-fg-muted font-medium">Total de Categorias</span>
            <div className="flex h-8 w-8 items-center justify-center rounded-2.5 bg-blue-500/10 text-blue-600 dark:text-blue-400">
              <FolderTree size={16} />
            </div>
          </div>
          <div className="flex items-baseline gap-2 mt-2">
            <span className="text-lg xl:text-xl 2xl:text-2xl font-bold font-mono text-fg-primary">
              {isLoading ? '...' : kpis.total}
            </span>
            <span className="text-xs font-semibold text-fg-muted">classificações</span>
          </div>
        </div>

        <div className="rounded-4 border border-border bg-surface p-4 xl:p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs xl:text-[13px] text-fg-muted font-medium">Categorias Ativas</span>
            <div className="flex h-8 w-8 items-center justify-center rounded-2.5 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 size={16} />
            </div>
          </div>
          <div className="flex items-baseline gap-2 mt-2">
            <span className="text-lg xl:text-xl 2xl:text-2xl font-bold font-mono text-fg-primary">
              {isLoading ? '...' : kpis.ativas}
            </span>
            <span className="text-xs font-semibold text-emerald-600 bg-emerald-500/10 px-2 py-0.5 rounded-full">
              disponíveis
            </span>
          </div>
        </div>

        <div className="rounded-4 border border-border bg-surface p-4 xl:p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs xl:text-[13px] text-fg-muted font-medium">Com Prazo de Licença</span>
            <div className="flex h-8 w-8 items-center justify-center rounded-2.5 bg-purple-500/10 text-purple-600 dark:text-purple-400">
              <Clock size={16} />
            </div>
          </div>
          <div className="flex items-baseline gap-2 mt-2">
            <span className="text-lg xl:text-xl 2xl:text-2xl font-bold font-mono text-purple-700 dark:text-purple-300">
              {isLoading ? '...' : `${kpis.comLicenca} ${kpis.comLicenca === 1 ? 'categoria' : 'categorias'}`}
            </span>
            <span className="text-xs font-semibold text-purple-600 bg-purple-500/10 px-2 py-0.5 rounded-full">
              cálculo de validade
            </span>
          </div>
        </div>
      </div>

      {/* Main Content Area */}
      {viewMode === 'list' ? (
        <div className="rounded-4 border border-border bg-surface p-3.5 sm:p-5 xl:p-6 shadow-xs min-h-[500px]">
          <CategoryTable
            categories={categories}
            isLoading={isLoading}
            isRefreshing={isRefreshing}
            onRefresh={() => loadData(true)}
            onNewCategory={handleOpenCreate}
            onEditCategory={handleOpenEdit}
            onInactivateCategory={handleOpenInactivate}
          />
        </div>
      ) : (
        <div className="rounded-4 border border-border bg-surface p-3.5 sm:p-5 xl:p-6 shadow-xs">
          <CategoryForm
            initialData={editingCategory}
            onSave={handleSaveCategory}
            onCancel={() => {
              setViewMode('list');
              setEditingCategory(null);
            }}
          />
        </div>
      )}

      {/* Inactivate Confirmation Modal */}
      <InactivateCategoryModal
        isOpen={isInactivateModalOpen}
        categoria={inactivatingCategory}
        onClose={() => {
          setIsInactivateModalOpen(false);
          setInactivatingCategory(null);
        }}
        onConfirm={handleConfirmInactivate}
      />
    </div>
  );
}
