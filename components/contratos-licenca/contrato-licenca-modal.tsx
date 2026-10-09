'use client';

import * as React from 'react';
import {
  ShieldCheck,
  Calendar,
  Clock,
  CheckCircle2,
  X,
  Package,
  Building,
  FileText,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatarPrazoLicenca, calcularVencimentoLicenca } from '@/lib/utils/licenca';
import { updateContratoLicencaAction } from '@/app/actions/contratos-licenca';
import { toast } from '@/lib/toast';
import type {
  ContratoLicencaRow,
  ContratoLicencaStatus,
  ContratoLicencaFormData,
} from './types';

export interface ContratoLicencaModalProps {
  isOpen: boolean;
  contrato: ContratoLicencaRow | null;
  onClose: () => void;
  onSuccess?: () => void;
}

export function ContratoLicencaModal({
  isOpen,
  contrato,
  onClose,
  onSuccess,
}: ContratoLicencaModalProps) {
  const [dataInicio, setDataInicio] = React.useState('');
  const [dataVencimento, setDataVencimento] = React.useState('');
  const [status, setStatus] = React.useState<ContratoLicencaStatus>('ATIVO');
  const [observacoes, setObservacoes] = React.useState('');
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (contrato) {
      setDataInicio(contrato.dataInicio ? String(contrato.dataInicio).slice(0, 10) : '');
      setDataVencimento(contrato.dataVencimento ? String(contrato.dataVencimento).slice(0, 10) : '');
      setStatus(contrato.status || 'ATIVO');
      setObservacoes(contrato.observacoes || '');
    } else {
      setDataInicio('');
      setDataVencimento('');
      setStatus('ATIVO');
      setObservacoes('');
    }
  }, [contrato]);

  if (!isOpen || !contrato) return null;

  const handleDataInicioChange = (novaData: string) => {
    setDataInicio(novaData);
    if (novaData && contrato.prazoLicencaValor && contrato.prazoLicencaUnidade) {
      const calc = calcularVencimentoLicenca(
        novaData,
        contrato.prazoLicencaValor,
        contrato.prazoLicencaUnidade
      );
      if (calc) {
        setDataVencimento(calc.toISOString().slice(0, 10));
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dataInicio || !dataVencimento) {
      toast.error('Informe a data inicial e a data de vencimento.');
      return;
    }

    setIsSubmitting(true);
    try {
      const payload: ContratoLicencaFormData = {
        dataInicio,
        dataVencimento,
        status,
        observacoes,
      };

      const res = await updateContratoLicencaAction(contrato.id, payload);
      if (res.success) {
        toast.success('Contrato de licença atualizado com sucesso!');
        if (onSuccess) onSuccess();
        onClose();
      } else {
        toast.error(res.error || 'Erro ao atualizar contrato.');
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Erro inesperado.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
      <div className="w-full max-w-xl rounded-5 border border-border bg-surface shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200 flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between p-4 sm:p-5 border-b border-border bg-surface-subtle shrink-0">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-3 bg-purple-500/15 text-purple-600 dark:text-purple-400">
              <ShieldCheck size={22} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm sm:text-base font-bold text-fg-primary">
                  Editar Contrato de Licença #{String(contrato.codigo).padStart(4, '0')}
                </h3>
              </div>
              <p className="text-xs text-fg-muted mt-0.5">
                Atualize as datas de vigência, status e observações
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

        {/* Body */}
        <form onSubmit={handleSubmit} className="p-4 sm:p-5 overflow-y-auto space-y-4 flex-1">
          {/* Card com Informações Básicas */}
          <div className="p-3.5 rounded-3.5 bg-brand-50 border border-border/80 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-bold text-fg-primary">
                <Building size={14} className="text-accent-9" />
                <span>{contrato.clienteNome || 'Cliente não identificado'}</span>
              </div>
              {contrato.vendaNumero && (
                <span className="inline-flex items-center gap-1 rounded-full bg-accent-9/10 px-2 py-0.5 font-mono text-[11px] font-bold text-accent-9">
                  <FileText size={11} /> Venda #{String(contrato.vendaNumero).padStart(4, '0')}
                </span>
              )}
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-border/60 text-fg-secondary">
              <div className="flex items-center gap-1.5 font-medium">
                <Package size={13} className="text-purple-600" />
                <span>{contrato.produtoDescricao}</span>
                <span className="text-fg-muted">({contrato.quantidade} un)</span>
              </div>
              <div className="inline-flex items-center gap-1 text-[11px] font-bold text-purple-700 dark:text-purple-300">
                <Clock size={11} />
                Prazo: {formatarPrazoLicenca(contrato.prazoLicencaValor, contrato.prazoLicencaUnidade)}
              </div>
            </div>
          </div>

          {/* Datas */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs xl:text-[13px] font-bold text-fg-primary flex items-center gap-1">
                <Calendar size={13} className="text-fg-muted" />
                <span>Data Inicial (Ativação) *</span>
              </label>
              <Input
                type="date"
                required
                value={dataInicio}
                onChange={(e) => handleDataInicioChange(e.target.value)}
                className="h-10 text-xs xl:text-[13px] font-medium"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs xl:text-[13px] font-bold text-purple-700 dark:text-purple-300 flex items-center gap-1">
                <Clock size={13} className="text-purple-600" />
                <span>Data de Vencimento *</span>
              </label>
              <Input
                type="date"
                required
                value={dataVencimento}
                onChange={(e) => setDataVencimento(e.target.value)}
                className="h-10 text-xs xl:text-[13px] font-bold text-purple-900 dark:text-purple-200 border-purple-500/30 bg-purple-500/5"
              />
            </div>
          </div>

          {/* Status */}
          <div className="space-y-1.5">
            <label className="text-xs xl:text-[13px] font-bold text-fg-primary">
              Status do Contrato *
            </label>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as ContratoLicencaStatus)}
              className="w-full h-10 rounded-3 border border-border bg-surface px-3 text-xs xl:text-[13px] text-fg-primary font-semibold focus:ring-2 focus:ring-accent-9/30 focus:border-accent-9 transition-colors cursor-pointer"
            >
              <option value="ATIVO">Ativo</option>
              <option value="RENOVADO">Renovado</option>
              <option value="CANCELADO">Cancelado</option>
            </select>
          </div>

          {/* Observações */}
          <div className="space-y-1.5">
            <label className="text-xs xl:text-[13px] font-bold text-fg-primary">
              Observações
            </label>
            <textarea
              value={observacoes}
              onChange={(e) => setObservacoes(e.target.value)}
              placeholder="Anotações internas sobre a licença, chave de ativação, renovação..."
              rows={3}
              className="w-full rounded-3 border border-border bg-surface px-3 py-2 text-xs xl:text-[13px] text-fg-primary placeholder:text-fg-muted focus:ring-2 focus:ring-accent-9/30 focus:border-accent-9 transition-colors resize-none"
            />
          </div>

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-3 pt-3 border-t border-border">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={isSubmitting}
              className="h-9 px-4 text-xs cursor-pointer"
            >
              Cancelar
            </Button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="relative group inline-flex items-center gap-1.5 rounded-3 bg-gradient-to-r from-[#0a0f1d] via-[#111827] to-[#0a0f1d] px-5 text-xs font-bold text-white border border-slate-800 shadow-md shadow-slate-950/20 hover:border-sky-500/50 hover:shadow-[0_0_20px_rgba(0,229,255,0.2)] active:scale-[0.99] transition-all cursor-pointer disabled:opacity-50 h-9"
            >
              <CheckCircle2 size={15} />
              <span>{isSubmitting ? 'Salvando...' : 'Salvar Alterações'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
