'use client';

import * as React from 'react';
import { CheckCircle2, X, Ban } from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import type { CategoriaProduto } from '@/db/schema/produtos';

export interface InactivateCategoryModalProps {
  isOpen: boolean;
  categoria: CategoriaProduto | null;
  onClose: () => void;
  onConfirm: (categoriaId: string, novoStatus: boolean) => Promise<void>;
}

export function InactivateCategoryModal({
  isOpen,
  categoria,
  onClose,
  onConfirm,
}: InactivateCategoryModalProps) {
  const [isLoading, setIsLoading] = React.useState(false);

  React.useEffect(() => {
    if (isOpen) {
      setIsLoading(false);
    }
  }, [isOpen]);

  if (!isOpen || !categoria) return null;

  const isCurrentlyActive = categoria.ativo;
  const targetStatus = !isCurrentlyActive;

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    try {
      await onConfirm(categoria.id, targetStatus);
      onClose();
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
      <div className="w-full max-w-md rounded-5 border border-border bg-surface shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200">
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-border bg-surface-subtle">
          <div className="flex items-center gap-2.5">
            <div
              className={cn(
                'flex h-9 w-9 items-center justify-center rounded-2.5',
                isCurrentlyActive
                  ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                  : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
              )}
            >
              {isCurrentlyActive ? <Ban size={18} /> : <CheckCircle2 size={18} />}
            </div>
            <div>
              <h4 className="text-xs font-bold text-fg-primary">
                {isCurrentlyActive ? 'Inativar Categoria' : 'Reativar Categoria'}
              </h4>
              <p className="text-[9pt] text-fg-muted font-mono">Cód #{categoria.codigo}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-2 text-fg-muted hover:text-fg-primary hover:bg-surface transition-colors cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleConfirm} className="p-4 space-y-4">
          <div className="p-3 rounded-3 bg-surface-subtle border border-border space-y-1">
            <p className="text-xs font-bold text-fg-primary">{categoria.nome}</p>
            {categoria.descricao && (
              <p className="text-[11px] text-fg-muted">{categoria.descricao}</p>
            )}
          </div>

          <p className="text-xs text-fg-secondary leading-relaxed">
            {isCurrentlyActive
              ? 'Ao inativar esta categoria, ela deixará de aparecer como opção ativa para novos produtos cadastrados, mas os produtos já vinculados permanecerão intactos.'
              : 'Ao reativar esta categoria, ela voltará a estar disponível para seleção no cadastro de produtos e tabelas do sistema.'}
          </p>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3.5 rounded-2.5 border border-border bg-surface text-xs font-semibold text-fg-secondary hover:bg-surface-hover cursor-pointer transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isLoading}
              className={cn(
                'h-8 px-4 rounded-2.5 text-xs font-bold text-white shadow-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors',
                isCurrentlyActive
                  ? 'bg-rose-600 hover:bg-rose-700'
                  : 'bg-emerald-600 hover:bg-emerald-700'
              )}
            >
              {isLoading ? 'Processando...' : isCurrentlyActive ? 'Confirmar Inativação' : 'Confirmar Reativação'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
