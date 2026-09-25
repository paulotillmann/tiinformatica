'use client';

import * as React from 'react';
import {
  Boxes,
  Plus,
  ArrowLeft,
  TrendingUp,
  DollarSign,
  Calendar,
  Package,
} from 'lucide-react';
import { PageHeader } from '@/components/layout/page-header';
import { Button } from '@/components/ui/button';
import { MovementTable } from '@/components/stock-movements/movement-table';
import { EntryForm } from '@/components/stock-movements/entry-form';
import { MovementDetailsDrawer } from '@/components/stock-movements/movement-details-drawer';
import { DeleteMovementModal } from '@/components/stock-movements/delete-movement-modal';
import type { Produto } from '@/db/schema/produtos';
import type { Fornecedor } from '@/db/schema/fornecedores';
import type { ViewMode, MovimentacaoRow, MovimentacaoKPIs, EntradaEstoqueFormData } from '@/components/stock-movements/types';
import {
  getMovimentacoesAction,
  createEntradaEstoqueAction,
  deleteMovimentacaoAction,
} from '@/app/actions/movimentacoes-estoque';
import { getProdutosAction } from '@/app/actions/produtos';
import { getFornecedoresAction } from '@/app/actions/fornecedores';
import { formatCurrencyBRL } from '@/lib/utils/masks-and-validators';
import { toast } from '@/lib/toast';

export default function EstoquePage() {
  const [viewMode, setViewMode] = React.useState<ViewMode>('list');
  const [movements, setMovements] = React.useState<MovimentacaoRow[]>([]);
  const [products, setProducts] = React.useState<Produto[]>([]);
  const [fornecedores, setFornecedores] = React.useState<Fornecedor[]>([]);
  const [kpis, setKpis] = React.useState<MovimentacaoKPIs>({
    totalEntradas: 0, valorTotalEntradas: 0, entradasMes: 0, ultimaEntrada: null,
  });
  const [isLoading, setIsLoading] = React.useState(true);
  const [isRefreshing, setIsRefreshing] = React.useState(false);

  // Estados para Ver e Excluir
  const [viewingMovement, setViewingMovement] = React.useState<MovimentacaoRow | null>(null);
  const [isDrawerOpen, setIsDrawerOpen] = React.useState(false);
  const [deletingMovement, setDeletingMovement] = React.useState<MovimentacaoRow | null>(null);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = React.useState(false);

  const loadData = React.useCallback(async (showRefreshing = false) => {
    if (showRefreshing) setIsRefreshing(true);
    else setIsLoading(true);

    try {
      const [movRes, prodRes, fornRes] = await Promise.all([
        getMovimentacoesAction(),
        getProdutosAction(),
        getFornecedoresAction(),
      ]);

      if (movRes.success) {
        setMovements(movRes.data);
        setKpis(movRes.kpis);
      } else {
        toast.error(movRes.error || 'Falha ao carregar movimentações.');
      }

      if (prodRes.success) setProducts(prodRes.data);
      if (fornRes.success) setFornecedores(fornRes.data);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Erro inesperado.');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  React.useEffect(() => { loadData(); }, [loadData]);

  const handleOpenCreate = () => {
    setViewMode('create');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenView = (movement: MovimentacaoRow) => {
    setViewingMovement(movement);
    setIsDrawerOpen(true);
  };

  const handleOpenDelete = (movement: MovimentacaoRow) => {
    setDeletingMovement(movement);
    setIsDeleteModalOpen(true);
  };

  const handleConfirmDelete = async (movementId: string, motivo?: string) => {
    const res = await deleteMovimentacaoAction(movementId, motivo);
    if (res.success) {
      toast.success('Movimentação excluída e saldo do produto estornado com sucesso!');
      await loadData(true);
    } else {
      toast.error(res.error || 'Erro ao excluir e estornar movimentação.');
    }
  };

  const handleSaveEntry = async (formData: EntradaEstoqueFormData) => {
    const result = await createEntradaEstoqueAction(formData);

    if (result.success) {
      toast.success('Entrada de estoque registrada com sucesso! Saldo do produto atualizado.');
      setViewMode('list');
      await loadData(true);
      return { success: true };
    }
    toast.error(result.error || 'Erro ao registrar entrada de estoque.');
    return { success: false, error: result.error };
  };

  // Produto associado ao movimento em exclusão (para preview de saldo)
  const productForDeletion = React.useMemo(() => {
    if (!deletingMovement) return null;
    return products.find((p) => p.id === deletingMovement.produtoId) || null;
  }, [deletingMovement, products]);

  // Quantidade total de itens físicos em estoque (soma dos saldos atuais)
  const totalItensEstoque = React.useMemo(() => {
    return products.reduce((acc, p) => {
      const qtd = parseFloat(String(p.estoqueAtual || '0'));
      return acc + (isNaN(qtd) ? 0 : qtd);
    }, 0);
  }, [products]);

  return (
    <div className="space-y-4 sm:space-y-4.5 animate-in fade-in duration-300">

      <PageHeader
        title={viewMode === 'create' ? 'Nova Entrada de Estoque' : 'Movimentações de Entrada'}
        subtitle={
          viewMode === 'create'
            ? 'Registre a entrada de produtos no almoxarifado com rastreabilidade completa'
            : 'Histórico completo de entradas no estoque — extrato progressivo por produto'
        }
        icon={Boxes}
        badge={viewMode === 'create' ? 'Entrada' : 'Almoxarifado'}
        badgeVariant="amber"
        breadcrumbs={
          viewMode === 'list'
            ? [{ label: 'Início', href: '/dashboard' }, { label: 'Estoque' }, { label: 'Movimentações de Entrada' }]
            : [{ label: 'Início', href: '/dashboard' }, { label: 'Estoque' }, { label: 'Movimentações de Entrada', href: '#' }, { label: 'Nova Entrada' }]
        }
        actions={
          viewMode === 'list' ? (
            <Button onClick={handleOpenCreate} className="gap-2 cursor-pointer">
              <Plus size={16} /><span>Nova Entrada</span>
            </Button>
          ) : (
            <Button variant="outline" onClick={() => setViewMode('list')}
              className="gap-2 cursor-pointer text-fg-secondary">
              <ArrowLeft size={16} /><span>Voltar ao Histórico</span>
            </Button>
          )
        }
      />

      {/* KPIs */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-4 border border-border bg-surface p-4 xl:p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs xl:text-[13px] text-fg-muted font-medium">Quantidade em Estoque</span>
            <div className="flex h-8 w-8 items-center justify-center rounded-2.5 bg-blue-500/10 text-blue-600 dark:text-blue-400">
              <Package size={16} />
            </div>
          </div>
          <div className="flex items-baseline gap-2 mt-2">
            <span className="text-lg xl:text-xl 2xl:text-2xl font-bold font-mono text-fg-primary">
              {isLoading
                ? '...'
                : totalItensEstoque.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}
            </span>
            <span className="text-xs font-semibold text-emerald-600 bg-emerald-500/10 px-2 py-0.5 rounded-full">
              {products.length} produtos
            </span>
          </div>
        </div>

        <div className="rounded-4 border border-border bg-surface p-4 xl:p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs xl:text-[13px] text-fg-muted font-medium">Entradas no Mês</span>
            <div className="flex h-8 w-8 items-center justify-center rounded-2.5 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <TrendingUp size={16} />
            </div>
          </div>
          <div className="flex items-baseline gap-2 mt-2">
            <span className="text-lg xl:text-xl 2xl:text-2xl font-bold font-mono text-fg-primary">
              {isLoading ? '...' : kpis.entradasMes}
            </span>
            <span className="text-xs font-semibold text-emerald-600 bg-emerald-500/10 px-2 py-0.5 rounded-full">
              {kpis.totalEntradas} total
            </span>
          </div>
        </div>

        <div className="rounded-4 border border-border bg-surface p-4 xl:p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs xl:text-[13px] text-fg-muted font-medium">Valor Total de Entradas</span>
            <div className="flex h-8 w-8 items-center justify-center rounded-2.5 bg-purple-500/10 text-purple-600 dark:text-purple-400">
              <DollarSign size={16} />
            </div>
          </div>
          <div className="flex items-baseline gap-2 mt-2">
            <span className="text-lg xl:text-xl 2xl:text-2xl font-bold font-mono text-fg-primary">
              {isLoading ? '...' : formatCurrencyBRL(kpis.valorTotalEntradas)}
            </span>
            <span className="text-xs font-semibold text-fg-muted">acumulado</span>
          </div>
        </div>

        <div className="rounded-4 border border-border bg-surface p-4 xl:p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs xl:text-[13px] text-fg-muted font-medium">Última Entrada</span>
            <div className="flex h-8 w-8 items-center justify-center rounded-2.5 bg-amber-500/10 text-amber-600 dark:text-amber-400">
              <Calendar size={16} />
            </div>
          </div>
          <div className="flex items-baseline gap-2 mt-2">
            <span className="text-base xl:text-lg 2xl:text-xl font-bold font-mono text-fg-primary truncate">
              {isLoading ? '...' : kpis.ultimaEntrada || 'Nenhuma'}
            </span>
          </div>
        </div>
      </div>

      {/* Main Content */}
      {viewMode === 'list' ? (
        <div className="rounded-4 border border-border bg-surface p-3.5 sm:p-5 xl:p-6 shadow-xs min-h-[500px]">
          <MovementTable
            movements={movements}
            products={products}
            fornecedores={fornecedores}
            isLoading={isLoading}
            isRefreshing={isRefreshing}
            onRefresh={() => loadData(true)}
            onNewEntry={handleOpenCreate}
            onViewMovement={handleOpenView}
            onDeleteMovement={handleOpenDelete}
          />
        </div>
      ) : (
        <div className="rounded-4 border border-border bg-surface p-3.5 sm:p-5 xl:p-6 shadow-xs">
          <EntryForm
            products={products}
            fornecedores={fornecedores}
            onSave={handleSaveEntry}
            onCancel={() => setViewMode('list')}
          />
        </div>
      )}

      {/* Drawer de Detalhes da Movimentação */}
      <MovementDetailsDrawer
        isOpen={isDrawerOpen}
        movement={viewingMovement}
        onClose={() => {
          setIsDrawerOpen(false);
          setViewingMovement(null);
        }}
      />

      {/* Modal de Exclusão e Estorno */}
      <DeleteMovementModal
        isOpen={isDeleteModalOpen}
        movement={deletingMovement}
        product={productForDeletion}
        onClose={() => {
          setIsDeleteModalOpen(false);
          setDeletingMovement(null);
        }}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
}
