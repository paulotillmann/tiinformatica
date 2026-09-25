'use client';

import * as React from 'react';
import { AlertTriangle, CheckCircle2, X, ShieldAlert, Ban } from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import type { Cliente } from '@/db/schema/clientes';

export interface InactivateClientModalProps {
  isOpen: boolean;
  cliente: Cliente | null;
  onClose: () => void;
  onConfirm: (clienteId: string, novoStatus: boolean, motivo?: string) => Promise<void>;
}

export function InactivateClientModal({
  isOpen,
  cliente,
  onClose,
  onConfirm,
}: InactivateClientModalProps) {
  const [motivo, setMotivo] = React.useState('');
  const [isLoading, setIsLoading] = React.useState(false);

  React.useEffect(() => {
    if (isOpen) {
      setMotivo('');
      setIsLoading(false);
    }
  }, [isOpen]);

  if (!isOpen || !cliente) return null;

  const isCurrentlyActive = cliente.ativo;
  const targetStatus = !isCurrentlyActive;

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    try {
      await onConfirm(cliente.id, targetStatus, motivo.trim() || undefined);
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
                'flex h-10 w-10 items-center justify-center rounded-3 shrink-0',
                isCurrentlyActive
                  ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                  : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
              )}
            >
              {isCurrentlyActive ? <Ban size={20} /> : <CheckCircle2 size={20} />}
            </div>
            <div>
              <h4 className="text-base font-bold text-fg-primary">
                {isCurrentlyActive ? 'Inativar Cadastro de Cliente' : 'Reativar Cadastro de Cliente'}
              </h4>
              <p className="text-xs text-fg-muted font-mono">
                Cód #{cliente.codigo} • {cliente.tipoPessoa}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isLoading}
            className="rounded-2 p-1.5 text-fg-muted hover:text-fg-primary hover:bg-brand-100 transition-colors cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        {/* Content & Form */}
        <form onSubmit={handleConfirm} className="p-4 space-y-3.5 text-xs lg:text-sm">
          {/* Main Warning Box */}
          <div
            className={cn(
              'p-3.5 rounded-3 border flex items-start gap-3',
              isCurrentlyActive
                ? 'bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-300'
                : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300',
            )}
          >
            <ShieldAlert size={20} className="shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs lg:text-sm leading-relaxed">
              {isCurrentlyActive ? (
                <>
                  <p className="font-bold text-fg-primary">
                    Atenção: O cliente não será mais exibido para consulta!
                  </p>
                  <p className="text-fg-secondary">
                    Ao inativar <strong>{cliente.nomeRazaoSocial}</strong>, este registro será ocultado de todas as consultas normais, novos pedidos, orçamentos e faturamentos em todo o sistema.
                  </p>
                </>
              ) : (
                <>
                  <p className="font-bold text-fg-primary">
                    Reativar este cliente no sistema?
                  </p>
                  <p className="text-fg-secondary">
                    Ao reativar <strong>{cliente.nomeRazaoSocial}</strong>, ele voltará a estar disponível para consultas, emissões fiscais e movimentações comerciais.
                  </p>
                </>
              )}
            </div>
          </div>

          {/* Client Details Summary */}
          <div className="p-3 rounded-3 bg-brand-50/70 border border-border/80 text-xs lg:text-sm space-y-1.5">
            <div className="flex justify-between">
              <span className="text-fg-muted">Razão Social:</span>
              <span className="font-bold text-fg-primary uppercase truncate max-w-[240px]">
                {cliente.nomeRazaoSocial}
              </span>
            </div>
            {cliente.cpfCnpj && (
              <div className="flex justify-between font-mono">
                <span className="text-fg-muted">Documento:</span>
                <span className="text-fg-secondary font-semibold">{cliente.cpfCnpj}</span>
              </div>
            )}
            {cliente.cidade && (
              <div className="flex justify-between">
                <span className="text-fg-muted">Localização:</span>
                <span className="text-fg-secondary uppercase">
                  {cliente.cidade} {cliente.estado ? `/ ${cliente.estado}` : ''}
                </span>
              </div>
            )}
          </div>

          {/* Motivo (Opcional) */}
          <div>
            <label className="block text-xs lg:text-sm font-semibold text-fg-primary mb-1.5">
              Motivo ou Justificativa (Opcional):
            </label>
            <input
              type="text"
              placeholder={isCurrentlyActive ? 'Ex: Empresa encerrou atividades / Inadimplência' : 'Ex: Regularização cadastral'}
              value={motivo}
              onChange={(e) => setMotivo(e.target.value)}
              className="h-10 w-full rounded-3 border border-border bg-surface px-3 text-xs lg:text-sm text-fg-primary placeholder:text-fg-muted focus:border-accent-9 focus:ring-1 focus:ring-accent-9"
            />
          </div>

          {/* Action Buttons */}
          <div className="pt-3 border-t border-border flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              disabled={isLoading}
              className="h-10 rounded-3 border border-border bg-surface px-4 text-xs lg:text-sm font-semibold text-fg-secondary hover:bg-brand-100 transition-colors cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isLoading}
              className={cn(
                'h-10 inline-flex items-center gap-2 rounded-3 px-5 text-xs lg:text-sm font-bold text-white shadow-sm transition-all cursor-pointer disabled:opacity-50',
                isCurrentlyActive
                  ? 'bg-rose-600 hover:bg-rose-700'
                  : 'bg-emerald-600 hover:bg-emerald-700',
              )}
            >
              {isLoading ? (
                <div className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full" />
              ) : isCurrentlyActive ? (
                <Ban size={15} />
              ) : (
                <CheckCircle2 size={15} />
              )}
              <span>{isCurrentlyActive ? 'Confirmar Inativação' : 'Confirmar Reativação'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
