'use client';

import * as React from 'react';
import { X, ShoppingBag, Loader2, Wrench, Building2, CheckCircle2 } from 'lucide-react';
import { VendaForm } from '@/components/vendas/venda-form';
import {
  getClientesForSelectAction,
  getProdutosForSelectAction,
  getFormasPagamentoForSelectAction,
} from '@/app/actions/vendas';
import type {
  VendaFormData,
  VendaComItens,
  ClienteOption,
  ProdutoOption,
} from '@/components/vendas/types';
import type { OSComHistorico, TipoServico } from './types';
import { TIPO_SERVICO_LABELS } from './types';

interface OSGerarPreVendaModalProps {
  isOpen: boolean;
  os: OSComHistorico | null;
  onClose: () => void;
  onConfirm: (formData: VendaFormData) => Promise<{ success: boolean; error?: string }>;
}

export function OSGerarPreVendaModal({
  isOpen,
  os,
  onClose,
  onConfirm,
}: OSGerarPreVendaModalProps) {
  const [isLoadingOptions, setIsLoadingOptions] = React.useState(false);
  const [clientes, setClientes] = React.useState<ClienteOption[]>([]);
  const [produtos, setProdutos] = React.useState<ProdutoOption[]>([]);
  const [formasPagamento, setFormasPagamento] = React.useState<{ id: string; nome: string }[]>([]);

  React.useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setIsLoadingOptions(true);

    Promise.all([
      getClientesForSelectAction(),
      getProdutosForSelectAction(),
      getFormasPagamentoForSelectAction(),
    ])
      .then(([cRes, pRes, fpRes]) => {
        if (!active) return;
        if (cRes.success) setClientes(cRes.data);
        if (pRes.success) setProdutos(pRes.data);
        if (fpRes.success) setFormasPagamento(fpRes.data);
      })
      .finally(() => {
        if (active) setIsLoadingOptions(false);
      });

    return () => {
      active = false;
    };
  }, [isOpen]);

  const initialVendaData = React.useMemo<Partial<VendaComItens> | null>(() => {
    if (!os) return null;

    const tipoLabel =
      TIPO_SERVICO_LABELS[os.tipoServico as TipoServico] || os.tipoServico;

    const obsLines: string[] = [
      `Ref.: OS #${os.numero} — ${os.titulo}`,
      `Tipo de Serviço: ${tipoLabel}`,
    ];

    if (os.descricao?.trim()) {
      obsLines.push(`Descrição: ${os.descricao.trim()}`);
    }

    if (os.solucaoAplicada?.trim()) {
      obsLines.push(`Solução Aplicada: ${os.solucaoAplicada.trim()}`);
    }

    return {
      tipo: 'PRE_VENDA',
      clienteId: os.clienteId || null,
      clienteNome: os.clienteNome || null,
      observacoes: obsLines.join('\n'),
      itens: [],
    };
  }, [os]);

  if (!isOpen || !os) return null;

  const tipoLabel =
    TIPO_SERVICO_LABELS[os.tipoServico as TipoServico] || os.tipoServico;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/45 backdrop-blur-sm animate-in fade-in duration-200"
        onClick={onClose}
      />

      {/* Modal Container */}
      <div className="relative w-full max-w-4xl max-h-[92vh] flex flex-col rounded-5 border border-border bg-surface shadow-2xl animate-in zoom-in-95 duration-200 overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-border/80 px-5 py-4 bg-brand-50/40 shrink-0">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-emerald-600 dark:text-emerald-400">
              <ShoppingBag size={20} />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm sm:text-base font-bold text-fg-primary">
                  Gerar Pré-Venda a partir da OS #{os.numero}
                </h2>
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 dark:bg-emerald-900/60 px-2 py-0.5 text-[10px] font-bold text-emerald-800 dark:text-emerald-200">
                  <CheckCircle2 size={11} />
                  Concluído
                </span>
              </div>
              <p className="text-xs text-fg-muted mt-0.5 line-clamp-1">
                {os.titulo}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-3 hover:bg-brand-100 text-fg-muted hover:text-fg-primary transition-colors cursor-pointer"
            title="Fechar"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
          {/* Resumo da OS */}
          <div className="rounded-4 border border-emerald-500/25 bg-emerald-500/5 p-3.5 space-y-2">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs">
              <span className="inline-flex items-center gap-1.5 font-semibold text-fg-primary">
                <Wrench size={13} className="text-emerald-600 dark:text-emerald-400" />
                {tipoLabel}
              </span>
              {os.clienteNome && (
                <span className="inline-flex items-center gap-1.5 text-fg-secondary">
                  <Building2 size={13} className="text-fg-muted" />
                  Cliente: <strong className="text-fg-primary">{os.clienteNome}</strong>
                </span>
              )}
            </div>
            {os.solucaoAplicada && (
              <p className="text-xs text-fg-secondary border-t border-emerald-500/15 pt-2 whitespace-pre-wrap">
                <strong className="text-fg-primary">Solução Aplicada:</strong> {os.solucaoAplicada}
              </p>
            )}
          </div>

          {isLoadingOptions ? (
            <div className="flex flex-col items-center justify-center py-16 text-fg-muted gap-2.5">
              <Loader2 className="h-6 w-6 animate-spin text-accent-9" />
              <span className="text-xs font-medium">
                Carregando produtos, clientes e formas de pagamento...
              </span>
            </div>
          ) : (
            <VendaForm
              key={os.id}
              initialData={initialVendaData}
              clientes={clientes}
              produtos={produtos}
              formasPagamento={formasPagamento}
              onSave={onConfirm}
              onCancel={onClose}
            />
          )}
        </div>
      </div>
    </div>
  );
}

