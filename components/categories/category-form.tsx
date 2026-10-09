'use client';

import * as React from 'react';
import {
  Tag,
  Save,
  ArrowLeft,
  Clock,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import type { CategoriaProduto } from '@/db/schema/produtos';
import {
  OPCOES_PRAZO_LICENCA,
  type CategoriaFormData,
  type PrazoLicencaUnidade,
} from './types';
import { formatarPrazoLicenca } from '@/lib/utils/licenca';

export interface CategoryFormProps {
  initialData?: CategoriaProduto | null;
  onSave: (data: CategoriaFormData) => Promise<{ success: boolean; error?: string }>;
  onCancel: () => void;
}

export function CategoryForm({
  initialData,
  onSave,
  onCancel,
}: CategoryFormProps) {
  const isEditing = !!initialData;

  const [nome, setNome] = React.useState(initialData?.nome || '');
  const [descricao, setDescricao] = React.useState(initialData?.descricao || '');
  const [prazoSelecionado, setPrazoSelecionado] = React.useState<string>(() => {
    if (initialData?.prazoLicencaValor && initialData?.prazoLicencaUnidade) {
      return `${initialData.prazoLicencaValor}_${initialData.prazoLicencaUnidade}`;
    }
    return 'null';
  });
  const [ativo, setAtivo] = React.useState(initialData?.ativo !== undefined ? initialData.ativo : true);

  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const nomeTrimmed = nome.trim();
    if (!nomeTrimmed) {
      setErrorMsg('O nome da categoria é obrigatório.');
      return;
    }

    setIsSubmitting(true);
    try {
      let prazoValor: number | null = null;
      let prazoUnidade: PrazoLicencaUnidade | null = null;

      if (prazoSelecionado !== 'null') {
        const [valStr, unitStr] = prazoSelecionado.split('_');
        prazoValor = parseInt(valStr, 10);
        prazoUnidade = unitStr as PrazoLicencaUnidade;
      }

      const payload: CategoriaFormData = {
        nome: nomeTrimmed,
        descricao: descricao.trim() || undefined,
        prazoLicencaValor: prazoValor,
        prazoLicencaUnidade: prazoUnidade,
        ativo,
      };

      const res = await onSave(payload);
      if (!res.success) {
        setErrorMsg(res.error || 'Erro ao salvar categoria.');
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro inesperado ao salvar.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6 animate-in fade-in duration-200">
      {/* Top Header Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-border">
        <div>
          <h2 className="text-base sm:text-lg font-bold text-fg-primary flex items-center gap-2">
            <Tag size={20} className="text-accent-9" />
            <span>{isEditing ? `Editar Categoria #${initialData.codigo}` : 'Nova Categoria de Produto'}</span>
          </h2>
          <p className="text-xs text-fg-muted mt-0.5">
            {isEditing
              ? 'Atualize os dados e regras de prazo de licença desta categoria'
              : 'Preencha as informações para registrar uma nova classificação no catálogo'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="h-9 px-4 rounded-2.5 border border-border bg-surface text-xs font-semibold text-fg-secondary hover:bg-surface-hover flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <ArrowLeft size={15} />
            <span>Cancelar</span>
          </button>
          <button
            type="submit"
            disabled={isSubmitting}
            className="relative group inline-flex items-center gap-1.5 rounded-3 bg-gradient-to-r from-[#0a0f1d] via-[#111827] to-[#0a0f1d] px-5 text-xs font-bold text-white border border-slate-800 shadow-md shadow-slate-950/20 hover:border-sky-500/50 hover:shadow-[0_0_20px_rgba(0,229,255,0.2)] active:scale-[0.99] transition-all cursor-pointer disabled:opacity-50 h-9"
          >
            <Save size={14} />
            <span>{isSubmitting ? 'Salvando...' : isEditing ? 'Atualizar Categoria' : 'Salvar Categoria'}</span>
          </button>
        </div>
      </div>

      {/* Error Alert */}
      {errorMsg && (
        <div className="p-3.5 rounded-3 bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs flex items-start gap-2 animate-in fade-in duration-150">
          <AlertCircle size={16} className="shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Main Form Fields */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-5">
        <div className="md:col-span-2">
          <label className="block text-xs font-bold text-fg-primary mb-1.5">
            Nome da Categoria <span className="text-rose-500">*</span>
          </label>
          <input
            type="text"
            required
            value={nome}
            onChange={(e) => setNome(e.target.value)}
            placeholder="EX: SOFTWARE & LICENÇAS, MEMÓRIAS, PERIFÉRICOS, SERVIÇOS DE TI..."
            className="h-10 w-full rounded-3 border border-border bg-surface px-3.5 text-xs sm:text-sm text-fg-primary uppercase placeholder:normal-case placeholder:text-fg-muted/60 focus:border-accent-9 focus:outline-none transition-colors"
          />
        </div>

        <div className="md:col-span-2">
          <label className="block text-xs font-semibold text-fg-primary mb-1.5">
            Descrição / Linha de Produtos
          </label>
          <textarea
            rows={3}
            value={descricao}
            onChange={(e) => setDescricao(e.target.value)}
            placeholder="Breve descrição dos tipos de itens e componentes agrupados nesta categoria..."
            className="w-full rounded-3 border border-border bg-surface p-3 text-xs sm:text-sm text-fg-primary uppercase placeholder:normal-case placeholder:text-fg-muted/60 focus:border-accent-9 focus:outline-none transition-colors"
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-fg-primary mb-1.5 flex items-center gap-1.5">
            <Clock size={15} className="text-accent-9" />
            <span>Prazo de Vencimento de Licença</span>
          </label>
          <select
            value={prazoSelecionado}
            onChange={(e) => setPrazoSelecionado(e.target.value)}
            className="h-10 w-full rounded-3 border border-border bg-surface px-3.5 text-xs sm:text-sm text-fg-primary focus:border-accent-9 focus:outline-none transition-colors"
          >
            {OPCOES_PRAZO_LICENCA.map((op, idx) => {
              const valKey = op.valor && op.unidade ? `${op.valor}_${op.unidade}` : 'null';
              return (
                <option key={idx} value={valKey}>
                  {op.label}
                </option>
              );
            })}
          </select>
          <p className="text-[11px] text-fg-muted mt-1.5">
            Permite o cálculo automático e notificações de expiração para itens desta categoria.
          </p>
        </div>

        <div className="flex flex-col justify-center">
          <div className="p-3.5 rounded-3 bg-brand-50 border border-border/80 flex items-start gap-3">
            <input
              type="checkbox"
              id="ativo-categoria"
              checked={ativo}
              onChange={(e) => setAtivo(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-border text-accent-9 focus:ring-accent-9"
            />
            <label htmlFor="ativo-categoria" className="cursor-pointer">
              <span className="text-xs font-bold text-fg-primary block">Categoria Ativa</span>
              <span className="text-[11px] text-fg-muted block mt-0.5">
                Categorias ativas ficam disponíveis para seleção imediata no cadastro de produtos.
              </span>
            </label>
          </div>
        </div>
      </div>

      {/* Action Footer */}
      <div className="flex items-center justify-end gap-2.5 pt-4 border-t border-border">
        <button
          type="button"
          onClick={onCancel}
          className="h-9 px-4 rounded-2.5 border border-border bg-surface text-xs font-semibold text-fg-secondary hover:bg-surface-hover cursor-pointer transition-colors"
        >
          Cancelar
        </button>
        <button
          type="submit"
          disabled={isSubmitting}
          className="relative group inline-flex items-center gap-1.5 rounded-3 bg-gradient-to-r from-[#0a0f1d] via-[#111827] to-[#0a0f1d] px-6 text-xs font-bold text-white border border-slate-800 shadow-md shadow-slate-950/20 hover:border-sky-500/50 hover:shadow-[0_0_20px_rgba(0,229,255,0.2)] active:scale-[0.99] transition-all cursor-pointer disabled:opacity-50 h-9"
        >
          <Save size={14} />
          <span>{isSubmitting ? 'Salvando...' : isEditing ? 'Salvar Alterações' : 'Cadastrar Categoria'}</span>
        </button>
      </div>
    </form>
  );
}
