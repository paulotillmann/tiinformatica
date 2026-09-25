'use client';

import * as React from 'react';
import {
  CreditCard,
  Plus,
  ArrowLeft,
  CheckCircle2,
  Search,
  Edit2,
  Ban,
  UserCheck,
  RefreshCw,
} from 'lucide-react';
import { PageHeader } from '@/components/layout/page-header';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { FormaPagamento } from '@/db/schema/formas-pagamento';
import type { FormaPagamentoFormData, ViewMode } from '@/components/formas-pagamento/types';
import {
  getFormasPagamentoAction,
  createFormaPagamentoAction,
  updateFormaPagamentoAction,
  toggleStatusFormaPagamentoAction,
} from '@/app/actions/formas-pagamento';
import { toast } from '@/lib/toast';

const TIPOS_PAGAMENTO = [
  'Dinheiro',
  'PIX',
  'Cartão Crédito',
  'Cartão Débito',
  'Boleto',
  'Transferência',
  'Cheque',
  'Crediário',
  'Outros',
];

export default function FormasPagamentoPage() {
  const [viewMode, setViewMode] = React.useState<ViewMode>('list');
  const [formas, setFormas] = React.useState<FormaPagamento[]>([]);
  const [isLoading, setIsLoading] = React.useState(true);
  const [editingForma, setEditingForma] = React.useState<FormaPagamento | null>(null);
  const [searchTerm, setSearchTerm] = React.useState('');
  const [isSaving, setIsSaving] = React.useState(false);

  // Form state
  const [formData, setFormData] = React.useState<FormaPagamentoFormData>({
    nome: '',
    descricao: '',
    tipo: '',
    prazo: 0,
    parcelas: 1,
    acrescimoPercentual: '0',
    descontoPercentual: '0',
    ativo: true,
  });

  const loadFormas = React.useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await getFormasPagamentoAction();
      if (res.success) {
        setFormas(res.data);
      } else {
        toast.error(res.error || 'Falha ao carregar formas de pagamento.');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Erro inesperado.';
      toast.error(msg);
    } finally {
      setIsLoading(false);
    }
  }, []);

  React.useEffect(() => {
    loadFormas();
  }, [loadFormas]);

  const resetForm = () => {
    setFormData({
      nome: '',
      descricao: '',
      tipo: '',
      prazo: 0,
      parcelas: 1,
      acrescimoPercentual: '0',
      descontoPercentual: '0',
      ativo: true,
    });
  };

  const handleOpenCreate = () => {
    resetForm();
    setEditingForma(null);
    setViewMode('create');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenEdit = (fp: FormaPagamento) => {
    setEditingForma(fp);
    setFormData({
      nome: fp.nome,
      descricao: fp.descricao || '',
      tipo: fp.tipo || '',
      prazo: fp.prazo ?? 0,
      parcelas: fp.parcelas ?? 1,
      acrescimoPercentual: fp.acrescimoPercentual || '0',
      descontoPercentual: fp.descontoPercentual || '0',
      ativo: fp.ativo,
    });
    setViewMode('edit');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      let result: { success: boolean; error?: string };

      if (viewMode === 'edit' && editingForma) {
        result = await updateFormaPagamentoAction(editingForma.id, formData);
      } else {
        result = await createFormaPagamentoAction(formData);
      }

      if (result.success) {
        toast.success(
          viewMode === 'edit'
            ? 'Forma de pagamento atualizada com sucesso!'
            : 'Nova forma de pagamento cadastrada com sucesso!',
        );
        setViewMode('list');
        setEditingForma(null);
        resetForm();
        await loadFormas();
      } else {
        toast.error(result.error || 'Erro ao salvar.');
      }
    } catch {
      toast.error('Erro inesperado ao salvar.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleStatus = async (fp: FormaPagamento) => {
    const res = await toggleStatusFormaPagamentoAction(fp.id, !fp.ativo);
    if (res.success) {
      toast.success(fp.ativo ? 'Forma de pagamento inativada.' : 'Forma de pagamento reativada.');
      await loadFormas();
    } else {
      toast.error(res.error || 'Erro ao alterar status.');
    }
  };

  const filteredFormas = formas.filter(
    (fp) =>
      fp.nome.toLowerCase().includes(searchTerm.toLowerCase()) ||
      (fp.tipo && fp.tipo.toLowerCase().includes(searchTerm.toLowerCase())) ||
      (fp.descricao && fp.descricao.toLowerCase().includes(searchTerm.toLowerCase())),
  );

  return (
    <div className="space-y-4 sm:space-y-4.5 animate-in fade-in duration-300">
      <PageHeader
        title={
          viewMode === 'create'
            ? 'Nova Forma de Pagamento'
            : viewMode === 'edit'
            ? 'Editar Forma de Pagamento'
            : 'Formas de Pagamento'
        }
        subtitle={
          viewMode === 'create'
            ? 'Cadastre uma nova forma de pagamento disponível para vendas'
            : viewMode === 'edit'
            ? `Editando: ${editingForma?.nome}`
            : 'Gerencie as formas de pagamento disponíveis para orçamentos e vendas'
        }
        icon={CreditCard}
        badge={viewMode === 'list' ? 'Cadastro' : viewMode === 'create' ? 'Inclusão' : 'Edição'}
        badgeVariant="accent"
        breadcrumbs={
          viewMode === 'list'
            ? [
                { label: 'Início', href: '/dashboard' },
                { label: 'Cadastros' },
                { label: 'Formas de Pagamento' },
              ]
            : [
                { label: 'Início', href: '/dashboard' },
                { label: 'Cadastros' },
                { label: 'Formas de Pagamento', href: '#' },
                { label: viewMode === 'create' ? 'Nova Forma' : 'Editar Forma' },
              ]
        }
        actions={
          viewMode === 'list' ? (
            <Button onClick={handleOpenCreate} className="gap-2 cursor-pointer">
              <Plus size={16} />
              <span>Nova Forma de Pagamento</span>
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={() => {
                setViewMode('list');
                setEditingForma(null);
                resetForm();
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
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-4 border border-border bg-surface p-4 shadow-xs">
          <span className="text-xs xl:text-[13px] text-fg-muted font-medium">Total Cadastradas</span>
          <div className="flex items-baseline gap-2 mt-1">
            <span className="font-mono text-xl font-bold text-fg-primary">
              {isLoading ? '...' : formas.length}
            </span>
          </div>
        </div>
        <div className="rounded-4 border border-border bg-surface p-4 shadow-xs">
          <span className="text-xs xl:text-[13px] text-fg-muted font-medium">Ativas</span>
          <div className="flex items-baseline gap-2 mt-1">
            <span className="font-mono text-xl font-bold text-emerald-600 dark:text-emerald-400">
              {isLoading ? '...' : formas.filter((f) => f.ativo).length}
            </span>
          </div>
        </div>
        <div className="rounded-4 border border-border bg-surface p-4 shadow-xs">
          <span className="text-xs xl:text-[13px] text-fg-muted font-medium">Inativas</span>
          <div className="flex items-baseline gap-2 mt-1">
            <span className="font-mono text-xl font-bold text-fg-secondary">
              {isLoading ? '...' : formas.filter((f) => !f.ativo).length}
            </span>
          </div>
        </div>
      </div>

      {/* Content Area */}
      {viewMode === 'list' ? (
        <div className="rounded-4 border border-border bg-surface p-4 xl:p-5 shadow-xs">
          {/* Search Bar */}
          <div className="flex flex-col sm:flex-row items-center gap-3 mb-4">
            <div className="relative w-full sm:w-80">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-muted" />
              <Input
                placeholder="Buscar por nome, tipo ou descrição..."
                className="pl-9 h-10 text-xs xl:text-[13px]"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 h-10 px-4 text-xs xl:text-[13px] text-fg-secondary ml-auto cursor-pointer"
              onClick={() => loadFormas()}
            >
              <RefreshCw size={14} />
              <span>Atualizar</span>
            </Button>
          </div>

          {/* Table */}
          {isLoading ? (
            <div className="flex items-center justify-center py-20">
              <div className="animate-spin h-8 w-8 border-2 border-accent-9 border-t-transparent rounded-full" />
            </div>
          ) : filteredFormas.length === 0 ? (
            <div className="text-center py-16">
              <CreditCard size={40} className="mx-auto text-fg-muted/40 mb-3" />
              <p className="text-sm font-semibold text-fg-muted">Nenhuma forma de pagamento encontrada</p>
              <p className="text-xs text-fg-muted mt-1">Cadastre a primeira forma de pagamento clicando no botão acima.</p>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-3 border border-border">
              <table className="w-full text-left text-xs xl:text-[13px]">
                <thead className="bg-brand-50 border-b border-border text-fg-muted font-semibold uppercase tracking-wider text-[11px] xl:text-xs">
                  <tr>
                    <th className="px-4 py-3">Cód.</th>
                    <th className="px-4 py-3">Nome</th>
                    <th className="px-4 py-3 hidden sm:table-cell">Tipo</th>
                    <th className="px-4 py-3 text-center hidden md:table-cell">Prazo (dias)</th>
                    <th className="px-4 py-3 text-center hidden md:table-cell">Parcelas</th>
                    <th className="px-4 py-3 text-center">Status</th>
                    <th className="px-4 py-3 text-center w-24">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {filteredFormas.map((fp) => (
                    <tr key={fp.id} className="hover:bg-brand-50/60 transition-colors">
                      <td className="px-4 py-2.5 font-bold font-mono text-fg-primary">
                        #{String(fp.codigo).padStart(3, '0')}
                      </td>
                      <td className="px-4 py-2.5 font-bold text-fg-primary">{fp.nome}</td>
                      <td className="px-4 py-2.5 text-fg-secondary hidden sm:table-cell">{fp.tipo || '—'}</td>
                      <td className="px-4 py-2.5 text-center text-fg-secondary hidden md:table-cell">{fp.prazo ?? 0}</td>
                      <td className="px-4 py-2.5 text-center text-fg-secondary hidden md:table-cell">{fp.parcelas ?? 1}x</td>
                      <td className="px-4 py-2.5 text-center">
                        {fp.ativo ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[11px] xl:text-xs font-bold text-emerald-600 dark:text-emerald-400">
                            <CheckCircle2 size={12} />
                            Ativa
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/10 px-2.5 py-0.5 text-[11px] xl:text-xs font-bold text-rose-600 dark:text-rose-400">
                            <Ban size={12} />
                            Inativa
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-center">
                        <div className="flex items-center justify-center gap-1">
                          <button
                            onClick={() => handleOpenEdit(fp)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-2 border border-border/80 bg-surface text-fg-secondary hover:bg-brand-100 hover:text-fg-primary transition-colors cursor-pointer"
                            title="Editar"
                          >
                            <Edit2 size={13} />
                          </button>
                          <button
                            onClick={() => handleToggleStatus(fp)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-2 border border-border/80 bg-surface text-fg-secondary hover:bg-brand-100 hover:text-fg-primary transition-colors cursor-pointer"
                            title={fp.ativo ? 'Inativar' : 'Reativar'}
                          >
                            {fp.ativo ? <Ban size={13} className="text-amber-600" /> : <UserCheck size={13} className="text-emerald-600" />}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        /* Form */
        <div className="rounded-4 border border-border bg-surface p-4 xl:p-6 shadow-xs">
          <form onSubmit={handleSave} className="space-y-5">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {/* Nome */}
              <div className="space-y-1.5">
                <label className="text-xs xl:text-[13px] font-semibold text-fg-primary">Nome *</label>
                <Input
                  value={formData.nome}
                  onChange={(e) => setFormData({ ...formData, nome: e.target.value })}
                  placeholder="Ex: PIX, Cartão de Crédito..."
                  required
                  className="h-10 text-xs xl:text-[13px]"
                />
              </div>

              {/* Tipo */}
              <div className="space-y-1.5">
                <label className="text-xs xl:text-[13px] font-semibold text-fg-primary">Tipo</label>
                <select
                  value={formData.tipo}
                  onChange={(e) => setFormData({ ...formData, tipo: e.target.value })}
                  className="w-full h-10 rounded-3 border border-border bg-surface px-3 text-xs xl:text-[13px] text-fg-primary focus:ring-2 focus:ring-accent-9/30 focus:border-accent-9 transition-colors"
                >
                  <option value="">Selecione...</option>
                  {TIPOS_PAGAMENTO.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </div>

              {/* Descrição */}
              <div className="space-y-1.5">
                <label className="text-xs xl:text-[13px] font-semibold text-fg-primary">Descrição</label>
                <Input
                  value={formData.descricao}
                  onChange={(e) => setFormData({ ...formData, descricao: e.target.value })}
                  placeholder="Descrição opcional..."
                  className="h-10 text-xs xl:text-[13px]"
                />
              </div>

              {/* Prazo */}
              <div className="space-y-1.5">
                <label className="text-xs xl:text-[13px] font-semibold text-fg-primary">Prazo (dias)</label>
                <Input
                  type="number"
                  value={formData.prazo}
                  onChange={(e) => setFormData({ ...formData, prazo: parseInt(e.target.value) || 0 })}
                  min={0}
                  className="h-10 text-xs xl:text-[13px]"
                />
              </div>

              {/* Parcelas */}
              <div className="space-y-1.5">
                <label className="text-xs xl:text-[13px] font-semibold text-fg-primary">Parcelas</label>
                <Input
                  type="number"
                  value={formData.parcelas}
                  onChange={(e) => setFormData({ ...formData, parcelas: parseInt(e.target.value) || 1 })}
                  min={1}
                  className="h-10 text-xs xl:text-[13px]"
                />
              </div>

              {/* Acréscimo % */}
              <div className="space-y-1.5">
                <label className="text-xs xl:text-[13px] font-semibold text-fg-primary">Acréscimo (%)</label>
                <Input
                  value={formData.acrescimoPercentual}
                  onChange={(e) => setFormData({ ...formData, acrescimoPercentual: e.target.value })}
                  placeholder="0"
                  className="h-10 text-xs xl:text-[13px]"
                />
              </div>
            </div>

            {/* Actions */}
            <div className="flex items-center justify-end gap-3 pt-4 border-t border-border">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setViewMode('list');
                  setEditingForma(null);
                  resetForm();
                }}
                className="h-9 px-4 text-xs xl:text-[13px] cursor-pointer"
              >
                Cancelar
              </Button>
              <Button type="submit" disabled={isSaving} className="gap-2 h-9 px-5 text-xs xl:text-[13px] cursor-pointer">
                {isSaving ? (
                  <div className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full" />
                ) : (
                  <CheckCircle2 size={15} />
                )}
                <span>{viewMode === 'edit' ? 'Salvar Alterações' : 'Cadastrar'}</span>
              </Button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
