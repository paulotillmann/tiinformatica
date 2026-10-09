'use client';

import * as React from 'react';
import {
  ShieldCheck,
  Clock,
  CheckCircle2,
  X,
  AlertCircle,
  Calendar,
  Package,
} from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import type { LicencasPendentesVendaData, ItemLicencaPendente } from './types';
import { formatarPrazoLicenca, calcularVencimentoLicenca } from '@/lib/utils/licenca';
import { gerarAlertasLicenciamentoAction } from '@/app/actions/vendas';
import { toast } from '@/lib/toast';

export interface LicencaConfirmationModalProps {
  isOpen: boolean;
  data: LicencasPendentesVendaData | null;
  onClose: () => void;
  onSuccess?: () => void;
}

export function LicencaConfirmationModal({
  isOpen,
  data,
  onClose,
  onSuccess,
}: LicencaConfirmationModalProps) {
  const [itens, setItens] = React.useState<ItemLicencaPendente[]>([]);
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (data?.itens) {
      // Clona os itens para edição no estado local
      setItens(
        data.itens.map((i) => ({
          ...i,
        }))
      );
    } else {
      setItens([]);
    }
  }, [data]);

  if (!isOpen || !data || itens.length === 0) return null;

  const handleDataInicioChange = (index: number, novaDataInicio: string) => {
    setItens((prev) => {
      const copy = [...prev];
      const item = { ...copy[index] };
      item.dataInicio = novaDataInicio;

      if (novaDataInicio && item.prazoLicencaValor && item.prazoLicencaUnidade) {
        const novaDataVenc = calcularVencimentoLicenca(
          novaDataInicio,
          item.prazoLicencaValor,
          item.prazoLicencaUnidade
        );
        if (novaDataVenc) {
          item.dataVencimento = novaDataVenc.toISOString().slice(0, 10);
        }
      }

      copy[index] = item;
      return copy;
    });
  };

  const handleDataVencimentoChange = (index: number, novaDataVenc: string) => {
    setItens((prev) => {
      const copy = [...prev];
      copy[index] = { ...copy[index], dataVencimento: novaDataVenc };
      return copy;
    });
  };

  const handleObservacoesChange = (index: number, obs: string) => {
    setItens((prev) => {
      const copy = [...prev];
      copy[index] = { ...copy[index], observacoes: obs };
      return copy;
    });
  };

  const handleConfirm = async () => {
    setIsSubmitting(true);
    try {
      const payload: LicencasPendentesVendaData = {
        ...data,
        itens,
      };

      const res = await gerarAlertasLicenciamentoAction(payload);
      if (res.success) {
        toast.success(
          res.count === 1
            ? '1 contrato de licenciamento registrado para acompanhamento de vencimento!'
            : `${res.count} contratos de licenciamento registrados para acompanhamento de vencimento!`
        );
        if (onSuccess) onSuccess();
        onClose();
      } else {
        toast.error(res.error || 'Erro ao registrar licenciamentos.');
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Erro inesperado ao gerar alertas.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
      <div className="w-full max-w-2xl rounded-5 border border-border bg-surface shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200 flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between p-4 sm:p-5 border-b border-border bg-surface-subtle shrink-0">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-3 bg-purple-500/15 text-purple-600 dark:text-purple-400">
              <ShieldCheck size={22} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm sm:text-base font-bold text-fg-primary">
                  Contratos de Licenciamento a Vencer
                </h3>
                <span className="inline-flex items-center gap-1 rounded-full bg-purple-500/10 px-2 py-0.5 text-[11px] font-bold text-purple-700 dark:text-purple-300 border border-purple-500/20">
                  <Clock size={11} />
                  Venda #{String(data.vendaNumero).padStart(4, '0')}
                </span>
              </div>
              <p className="text-xs text-fg-muted mt-0.5">
                {data.clienteNome ? `Cliente: ${data.clienteNome}` : 'Confirme os prazos e datas de vigência'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-2 text-fg-muted hover:text-fg-primary hover:bg-surface transition-colors cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-4 flex-1">
          <div className="p-3.5 rounded-3.5 bg-brand-50 border border-border/80 text-xs text-fg-secondary flex items-start gap-2.5">
            <AlertCircle size={16} className="text-accent-9 shrink-0 mt-0.5" />
            <span>
              A venda foi <strong>aprovada</strong>. Os produtos abaixo possuem prazo de validade configurado na categoria e serão registrados na tabela de acompanhamento e alertas de licenciamentos.
            </span>
          </div>

          {/* List of License Items */}
          <div className="space-y-3">
            {itens.map((item, index) => (
              <div
                key={item.vendaItemId || index}
                className="p-4 rounded-4 border border-border bg-surface hover:border-accent-9/40 transition-colors space-y-3.5 shadow-2xs"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-border/60">
                  <div className="flex items-center gap-2">
                    <div className="flex h-7 w-7 items-center justify-center rounded-2 bg-purple-500/10 text-purple-600 dark:text-purple-400 shrink-0">
                      <Package size={14} />
                    </div>
                    <div>
                      <span className="text-xs sm:text-[13px] font-bold text-fg-primary uppercase block">
                        {item.produtoDescricao}
                      </span>
                      <span className="text-[11px] text-fg-muted">
                        Qtd: {item.quantidade} {item.produtoCodigo ? `• Cód #${item.produtoCodigo}` : ''}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 self-start sm:self-auto">
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-purple-500/10 text-purple-700 dark:text-purple-300 border border-purple-500/20">
                      <Clock size={12} />
                      Prazo: {formatarPrazoLicenca(item.prazoLicencaValor, item.prazoLicencaUnidade)}
                    </span>
                  </div>
                </div>

                {/* Date Inputs */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-fg-primary mb-1 flex items-center gap-1">
                      <Calendar size={12} className="text-fg-muted" />
                      <span>Data Inicial (Ativação):</span>
                    </label>
                    <input
                      type="date"
                      required
                      value={item.dataInicio}
                      onChange={(e) => handleDataInicioChange(index, e.target.value)}
                      className="h-9 w-full rounded-2.5 border border-border bg-surface px-3 text-xs text-fg-primary focus:border-accent-9 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-purple-700 dark:text-purple-300 mb-1 flex items-center gap-1">
                      <Clock size={12} className="text-purple-600" />
                      <span>Data de Vencimento:</span>
                    </label>
                    <input
                      type="date"
                      required
                      value={item.dataVencimento}
                      onChange={(e) => handleDataVencimentoChange(index, e.target.value)}
                      className="h-9 w-full rounded-2.5 border border-purple-500/30 bg-purple-500/5 px-3 text-xs font-bold text-purple-800 dark:text-purple-200 focus:border-purple-600 focus:outline-none"
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-between p-4 sm:p-5 border-t border-border bg-surface-subtle shrink-0">
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="h-9 px-4 rounded-2.5 border border-border bg-surface text-xs font-semibold text-fg-secondary hover:bg-surface-hover cursor-pointer transition-colors"
          >
            Ignorar / Fechar
          </button>

          <button
            type="button"
            onClick={handleConfirm}
            disabled={isSubmitting}
            className="relative group inline-flex items-center gap-1.5 rounded-3 bg-gradient-to-r from-[#0a0f1d] via-[#111827] to-[#0a0f1d] px-5 text-xs font-bold text-white border border-slate-800 shadow-md shadow-slate-950/20 hover:border-sky-500/50 hover:shadow-[0_0_20px_rgba(0,229,255,0.2)] active:scale-[0.99] transition-all cursor-pointer disabled:opacity-50 h-9"
          >
            <CheckCircle2 size={15} />
            <span>{isSubmitting ? 'Gerando Alertas...' : 'Confirmar e Gerar Alertas de Licença'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
