'use client';

import * as React from 'react';
import { XCircle, X, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { ContaReceberRow } from '@/components/contas-receber/types';

interface CancelarTituloModalProps {
  isOpen: boolean;
  conta: ContaReceberRow | null;
  onClose: () => void;
  onConfirm: (contaId: string, motivo: string) => Promise<void>;
}

function formatCurrency(val: string | number | null | undefined): string {
  const num = parseFloat(String(val || '0'));
  return num.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

const MOTIVOS_SUGERIDOS = [
  'Cancelamento a pedido do cliente',
  'Lançamento duplicado / incorreto',
  'Venda cancelada ou devolvida',
  'Negociação ou parcelamento refeito',
];

export function CancelarTituloModal({
  isOpen,
  conta,
  onClose,
  onConfirm,
}: CancelarTituloModalProps) {
  const [motivo, setMotivo] = React.useState('');
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [error, setError] = React.useState('');
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);

  React.useEffect(() => {
    if (isOpen) {
      setMotivo('');
      setError('');
    }
  }, [isOpen]);

  if (!isOpen || !conta) return null;

  const handleConfirm = async () => {
    setError('');
    const motivoLimpo = motivo.trim();

    if (!motivoLimpo) {
      setError('Por favor, informe o motivo do cancelamento para continuar.');
      textareaRef.current?.focus();
      return;
    }

    setIsSubmitting(true);
    try {
      await onConfirm(conta.id, motivoLimpo);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erro ao cancelar título.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onClose} />

      {/* Modal */}
      <div className="relative z-10 w-full max-w-md mx-4 rounded-5 border border-border/80 bg-surface p-6 shadow-2xl animate-in fade-in zoom-in-95 duration-200">
        {/* Close */}
        <button
          onClick={onClose}
          disabled={isSubmitting}
          className="absolute top-4 right-4 p-1 rounded-2 text-fg-muted hover:text-fg-primary hover:bg-brand-100 transition-colors cursor-pointer disabled:opacity-50"
        >
          <X size={16} />
        </button>

        {/* Header */}
        <div className="flex items-center gap-3 mb-4">
          <div className="flex h-10 w-10 items-center justify-center rounded-3 bg-rose-500/10 shrink-0">
            <XCircle size={20} className="text-rose-600" />
          </div>
          <div>
            <h3 className="font-bold text-base lg:text-lg text-fg-primary">
              Cancelar Título a Receber
            </h3>
            <p className="text-xs lg:text-sm text-fg-muted font-medium">
              {conta.documento} — {conta.clienteNome || 'Sem cliente'}
            </p>
          </div>
        </div>

        {/* Warning */}
        <div className="rounded-3 border border-rose-500/30 bg-rose-500/10 p-3 mb-4">
          <p className="text-xs lg:text-sm font-medium text-rose-600">
            <AlertTriangle size={14} className="inline mr-1 -mt-0.5" />
            Ao cancelar, este título não poderá mais ser liquidado. Esta ação é irreversível.
          </p>
        </div>

        {/* Error Alert */}
        {error && (
          <div className="rounded-3 border border-rose-500/40 bg-rose-500/15 p-3 mb-4 animate-in fade-in">
            <p className="text-xs lg:text-sm font-bold text-rose-600">{error}</p>
          </div>
        )}

        {/* Info */}
        <div className="space-y-2 mb-4 bg-brand-50/70 p-3.5 rounded-3 border border-border/60">
          <div className="flex items-center justify-between text-xs lg:text-sm">
            <span className="text-fg-muted">Valor Original:</span>
            <span className="font-bold font-mono text-fg-primary">
              {formatCurrency(conta.valorOriginal)}
            </span>
          </div>
          <div className="flex items-center justify-between text-xs lg:text-sm">
            <span className="text-fg-muted">Saldo Devedor:</span>
            <span className="font-bold font-mono text-rose-600 text-sm lg:text-base">
              {formatCurrency(conta.saldoDevedor)}
            </span>
          </div>
          {conta.vendaNumero && (
            <div className="flex items-center justify-between text-xs lg:text-sm">
              <span className="text-fg-muted">Origem:</span>
              <span className="font-semibold text-fg-secondary">
                Venda #{String(conta.vendaNumero).padStart(4, '0')}
              </span>
            </div>
          )}
        </div>

        {/* Motivo */}
        <div className="space-y-2 mb-5">
          <label className="text-xs lg:text-sm font-semibold text-fg-secondary block">
            Motivo do Cancelamento *
          </label>
          <textarea
            ref={textareaRef}
            value={motivo}
            onChange={(e) => {
              setMotivo(e.target.value);
              if (error) setError('');
            }}
            placeholder="Informe o motivo do cancelamento..."
            rows={3}
            className={`w-full rounded-3 border bg-surface px-3 py-2 text-xs lg:text-sm text-fg-primary placeholder:text-fg-muted focus:ring-2 transition-colors resize-none ${
              error
                ? 'border-rose-500 focus:ring-rose-500/30'
                : 'border-border focus:ring-accent-9/30 focus:border-accent-9'
            }`}
          />

          {/* Atalhos de motivos */}
          <div className="flex flex-wrap gap-1.5">
            {MOTIVOS_SUGERIDOS.map((sug) => (
              <button
                key={sug}
                type="button"
                onClick={() => {
                  setMotivo(sug);
                  if (error) setError('');
                }}
                className="text-[11px] px-2.5 py-1 rounded-full border border-border bg-surface text-fg-muted hover:text-fg-primary hover:border-accent-9 transition-colors cursor-pointer font-medium"
              >
                {sug}
              </button>
            ))}
          </div>
        </div>

        {/* Actions */}
        <div className="flex items-center gap-3">
          <Button
            type="button"
            onClick={handleConfirm}
            disabled={isSubmitting}
            className="h-10 gap-2 cursor-pointer flex-1 bg-rose-600 hover:bg-rose-700 text-white font-semibold text-xs lg:text-sm"
          >
            {isSubmitting ? (
              <div className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full" />
            ) : (
              <XCircle size={16} />
            )}
            <span>Confirmar Cancelamento</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={isSubmitting}
            className="h-10 cursor-pointer flex-1 text-xs lg:text-sm font-semibold"
          >
            Voltar
          </Button>
        </div>
      </div>
    </div>
  );
}
