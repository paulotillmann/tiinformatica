'use client';

import {
  ShoppingBag,
  User,
  Clock,
  ChevronRight,
  AlertTriangle,
  Package,
  CheckCircle2,
  FileCheck,
  XCircle,
  Tag,
  Printer,
} from 'lucide-react';
import type { VendaRow, StatusVenda, TipoVenda } from '@/components/vendas/types';
import { cn } from '@/lib/utils/cn';

interface VendaMobileCardProps {
  venda: VendaRow;
  onSelect: (venda: VendaRow) => void;
  onPrint?: (venda: VendaRow) => void;
}

const STATUS_CONFIG: Record<StatusVenda, { label: string; bg: string; text: string; border: string; icon: React.ElementType }> = {
  RASCUNHO: {
    label: 'Rascunho',
    bg: 'bg-slate-100 dark:bg-zinc-800/80',
    text: 'text-slate-700 dark:text-zinc-300',
    border: 'border-slate-200 dark:border-zinc-700',
    icon: Clock,
  },
  AGUARDANDO_APROVACAO: {
    label: 'Aguardando',
    bg: 'bg-amber-50 dark:bg-amber-500/15',
    text: 'text-amber-700 dark:text-amber-400',
    border: 'border-amber-200 dark:border-amber-500/30',
    icon: Clock,
  },
  APROVADA: {
    label: 'Aprovada',
    bg: 'bg-sky-50 dark:bg-sky-500/15',
    text: 'text-sky-700 dark:text-sky-400',
    border: 'border-sky-200 dark:border-sky-500/30',
    icon: CheckCircle2,
  },
  FATURADA: {
    label: 'Faturada',
    bg: 'bg-emerald-50 dark:bg-emerald-500/15',
    text: 'text-emerald-700 dark:text-emerald-400',
    border: 'border-emerald-200 dark:border-emerald-500/30',
    icon: FileCheck,
  },
  CANCELADA: {
    label: 'Cancelada',
    bg: 'bg-rose-50 dark:bg-rose-500/15',
    text: 'text-rose-700 dark:text-rose-400',
    border: 'border-rose-200 dark:border-rose-500/30',
    icon: XCircle,
  },
};

const TIPO_CONFIG: Record<TipoVenda, { label: string; badge: string }> = {
  ORCAMENTO: {
    label: 'Orçamento',
    badge: 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-500/15 dark:text-purple-300 dark:border-purple-500/30',
  },
  PRE_VENDA: {
    label: 'Pré-venda',
    badge: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30',
  },
  VENDA: {
    label: 'Venda',
    badge: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30',
  },
};

export function VendaMobileCard({ venda, onSelect, onPrint }: VendaMobileCardProps) {
  const statusCfg = STATUS_CONFIG[venda.status as StatusVenda] || STATUS_CONFIG.RASCUNHO;
  const tipoCfg = TIPO_CONFIG[venda.tipo as TipoVenda] || TIPO_CONFIG.VENDA;
  const StatusIcon = statusCfg.icon;

  const dataEmissaoStr = venda.dataEmissao
    ? new Date(venda.dataEmissao).toLocaleDateString('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—';

  const valorTotalNum = parseFloat(String(venda.valorTotal || '0'));
  const valorFormatado = valorTotalNum.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });

  const isVencido = (() => {
    if (!venda.dataValidade || venda.status === 'FATURADA' || venda.status === 'CANCELADA') return false;
    const today = new Date().toISOString().split('T')[0];
    return venda.dataValidade < today;
  })();

  return (
    <div
      onClick={() => onSelect(venda)}
      className={cn(
        'group relative rounded-2xl border bg-white dark:bg-[#0a0f1d]/95 p-4 backdrop-blur-md transition-all duration-200 active:scale-[0.99] cursor-pointer shadow-sm dark:shadow-lg hover:shadow-md space-y-3',
        isVencido
          ? 'border-amber-300 dark:border-amber-500/40'
          : 'border-slate-200/90 dark:border-sky-500/20 hover:border-sky-400 dark:hover:border-[#00e5ff]/50'
      )}
    >
      {/* Top row: Number, Tipo badge & Status badge */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs font-bold text-sky-700 dark:text-[#00e5ff] bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-500/30 px-2 py-0.5 rounded-lg">
            #{String(venda.numero ?? '').padStart(4, '0')}
          </span>
          <span
            className={cn(
              'text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md border',
              tipoCfg.badge
            )}
          >
            {tipoCfg.label}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {isVencido && (
            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-500/20 border border-amber-300 dark:border-amber-500/40 px-2 py-0.5 rounded-md">
              <AlertTriangle className="h-3 w-3 text-amber-600 dark:text-amber-400" />
              Expirado
            </span>
          )}

          <span
            className={cn(
              'text-[11px] font-semibold px-2.5 py-0.5 rounded-full border flex items-center gap-1.5',
              statusCfg.bg,
              statusCfg.text,
              statusCfg.border
            )}
          >
            <StatusIcon className="h-3 w-3" />
            {statusCfg.label}
          </span>
        </div>
      </div>

      {/* Customer Name & Total */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0">
          <p className="text-xs text-slate-400 dark:text-zinc-400 font-medium flex items-center gap-1 mb-0.5">
            <User className="h-3 w-3 text-sky-600 dark:text-[#00e5ff]" />
            Cliente
          </p>
          <h3 className="text-sm font-bold text-slate-900 dark:text-white leading-snug truncate group-hover:text-sky-600 dark:group-hover:text-sky-300 transition-colors">
            {venda.clienteNome || 'Consumidor Final'}
          </h3>
        </div>

        <div className="text-right shrink-0">
          <p className="text-[10px] uppercase font-semibold text-slate-400 dark:text-zinc-400">Total</p>
          <p className="text-base font-extrabold text-slate-900 dark:text-[#00e5ff] tracking-tight">
            {valorFormatado}
          </p>
        </div>
      </div>

      {/* Details Row: Items count, Payment Method & Date */}
      <div className="pt-2 border-t border-slate-100 dark:border-zinc-800/80 flex items-center justify-between text-xs text-slate-500 dark:text-zinc-400">
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1 text-[11px]">
            <Package className="h-3.5 w-3.5 text-slate-400 dark:text-zinc-400" />
            <span>{venda.itensCount ?? 0} {venda.itensCount === 1 ? 'item' : 'itens'}</span>
          </span>

          {venda.formaPagamentoNome && (
            <span className="hidden xs:inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-zinc-300">
              <Tag className="h-3 w-3 text-slate-400 dark:text-zinc-400" />
              <span className="truncate max-w-[100px]">{venda.formaPagamentoNome}</span>
            </span>
          )}
        </div>

        <span className="text-[11px] text-slate-400 dark:text-zinc-400 flex items-center gap-1">
          <Clock className="h-3 w-3 text-slate-400 dark:text-zinc-400" />
          {dataEmissaoStr}
        </span>
      </div>

      {/* Footer Action link & Print receipt */}
      <div className="pt-1 flex items-center justify-between gap-2" onClick={(e) => e.stopPropagation()}>
        {onPrint ? (
          <button
            type="button"
            onClick={() => onPrint(venda)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-slate-100 dark:bg-zinc-800/90 text-slate-700 dark:text-zinc-300 hover:text-sky-600 dark:hover:text-[#00e5ff] text-[11px] font-semibold active:scale-95 transition-all shadow-2xs cursor-pointer"
            title="Imprimir Recibo / Comprovante PDF"
          >
            <Printer className="h-3.5 w-3.5" />
            <span>Recibo PDF</span>
          </button>
        ) : <div />}

        <button
          type="button"
          onClick={() => onSelect(venda)}
          className={cn(
            "inline-flex items-center gap-1 text-xs font-semibold transition-colors cursor-pointer",
            venda.status === 'RASCUNHO'
              ? "text-amber-600 dark:text-amber-400 group-hover:text-amber-700 dark:group-hover:text-amber-300"
              : "text-sky-600 dark:text-[#00e5ff] group-hover:text-sky-800 dark:group-hover:text-white"
          )}
        >
          <span>{venda.status === 'RASCUNHO' ? 'Editar / Detalhes' : 'Ver detalhes'}</span>
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
