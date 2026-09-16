'use client';

import { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { MobileHeader } from '@/components/mobile/mobile-header';
import { VendaMobileCard } from '@/components/mobile/venda-mobile-card';
import { VendaMobileDetailDrawer } from '@/components/mobile/venda-mobile-detail-drawer';
import { getVendasAction, getVendaByIdAction } from '@/app/actions/vendas';
import { generateVendaPdf } from '@/lib/utils/venda-pdf';
import type { VendaRow, VendaKPIs, TipoVenda, StatusVenda } from '@/components/vendas/types';
import {
  ShoppingBag,
  Plus,
  Search,
  X,
  RefreshCw,
  Loader2,
  FolderOpen,
  Filter,
  TrendingUp,
  Clock,
  Sparkles,
  ChevronDown,
  ArrowRight,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils/cn';

type FilterChip = 'ULTIMAS_7' | 'TODAS' | 'VENDA' | 'PRE_VENDA' | 'ORCAMENTO' | 'FATURADA' | 'APROVADA';

const FILTER_CHIPS: { id: FilterChip; label: string }[] = [
  { id: 'ULTIMAS_7', label: '7 Últimas' },
  { id: 'TODAS', label: 'Todas' },
  { id: 'VENDA', label: 'Vendas' },
  { id: 'PRE_VENDA', label: 'Pré-vendas' },
  { id: 'ORCAMENTO', label: 'Orçamentos' },
  { id: 'FATURADA', label: 'Faturadas' },
  { id: 'APROVADA', label: 'Aprovadas' },
];

export default function MobileVendasPage() {
  const [loading, setLoading] = useState(true);
  const [vendas, setVendas] = useState<VendaRow[]>([]);
  const [kpis, setKpis] = useState<VendaKPIs>({
    total: 0,
    orcamentos: 0,
    preVendas: 0,
    vendas: 0,
    valorPipeline: 0,
    valorFaturado: 0,
    taxaConversao: 0,
    vencidos: 0,
  });

  const [searchTerm, setSearchTerm] = useState('');
  const [activeChip, setActiveChip] = useState<FilterChip>('ULTIMAS_7');
  const [selectedVenda, setSelectedVenda] = useState<VendaRow | null>(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [showAllCards, setShowAllCards] = useState(false);

  async function loadData() {
    setLoading(true);
    try {
      const res = await getVendasAction();
      if (res.success && res.data) {
        setVendas(res.data);
        if (res.kpis) {
          setKpis(res.kpis);
        }
      } else if (res.error) {
        toast.error(res.error);
      }
    } catch {
      toast.error('Erro ao carregar vendas.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData();
  }, []);

  // Filtragem de dados
  const filteredVendas = useMemo(() => {
    let list = [...vendas];

    // Filtro por texto
    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase();
      list = list.filter((v) => {
        const matchNumber = String(v.numero ?? '').includes(q);
        const matchClient = v.clienteNome?.toLowerCase().includes(q);
        const matchSeller = v.vendedorNome?.toLowerCase().includes(q);
        const matchObs = v.observacoes?.toLowerCase().includes(q);
        return matchNumber || matchClient || matchSeller || matchObs;
      });
    }

    // Filtro de Chips
    if (activeChip === 'ULTIMAS_7') {
      // Pega as 7 mais recentes
      return list.slice(0, 7);
    } else if (activeChip === 'VENDA') {
      list = list.filter((v) => v.tipo === 'VENDA');
    } else if (activeChip === 'PRE_VENDA') {
      list = list.filter((v) => v.tipo === 'PRE_VENDA');
    } else if (activeChip === 'ORCAMENTO') {
      list = list.filter((v) => v.tipo === 'ORCAMENTO');
    } else if (activeChip === 'FATURADA') {
      list = list.filter((v) => v.status === 'FATURADA');
    } else if (activeChip === 'APROVADA') {
      list = list.filter((v) => v.status === 'APROVADA');
    }

    // Se o chip for TODAS ou os filtros específicos, e showAllCards for falso e tiver muitos itens
    if (activeChip === 'TODAS' && !showAllCards && !searchTerm.trim()) {
      return list.slice(0, 7);
    }

    return list;
  }, [vendas, activeChip, searchTerm, showAllCards]);

  // Contadores para os chips
  const counts = useMemo(() => {
    return {
      ULTIMAS_7: Math.min(vendas.length, 7),
      TODAS: vendas.length,
      VENDA: vendas.filter((v) => v.tipo === 'VENDA').length,
      PRE_VENDA: vendas.filter((v) => v.tipo === 'PRE_VENDA').length,
      ORCAMENTO: vendas.filter((v) => v.tipo === 'ORCAMENTO').length,
      FATURADA: vendas.filter((v) => v.status === 'FATURADA').length,
      APROVADA: vendas.filter((v) => v.status === 'APROVADA').length,
    };
  }, [vendas]);

  function handleSelectVenda(venda: VendaRow) {
    setSelectedVenda(venda);
    setIsDrawerOpen(true);
  }

  async function handlePrintPdf(venda: VendaRow) {
    const toastId = toast.loading('Gerando recibo PDF...');
    try {
      const res = await getVendaByIdAction(venda.id);
      if (res.success && res.data) {
        toast.dismiss(toastId);
        generateVendaPdf(res.data);
      } else {
        toast.error(res.error || 'Erro ao carregar recibo da venda.', { id: toastId });
      }
    } catch {
      toast.error('Falha ao abrir recibo da venda.', { id: toastId });
    }
  }

  const formatCurrency = (val: number) => {
    return val.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  };

  return (
    <div className="flex-1 flex flex-col">
      <MobileHeader />

      <div className="px-4 py-3 space-y-3.5">
        {/* Title Bar with New Button */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-lg font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2">
              <ShoppingBag className="h-5 w-5 text-sky-600 dark:text-[#00e5ff]" />
              Vendas & Orçamentos
            </h1>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              {activeChip === 'ULTIMAS_7'
                ? `Exibindo as 7 últimas vendas de ${vendas.length}`
                : `${filteredVendas.length} de ${vendas.length} registros`}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={loadData}
              disabled={loading}
              className="flex h-9 w-9 items-center justify-center rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-white active:scale-95 transition-all shadow-xs cursor-pointer"
              title="Recarregar vendas"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>

            <Link
              href="/mobile/vendas/nova"
              className="flex h-9 items-center gap-1.5 px-3 rounded-xl bg-gradient-to-r from-[#00e5ff] via-[#38bdf8] to-[#0284c7] text-black font-bold text-xs shadow-md active:scale-95 transition-all"
            >
              <Plus className="h-4 w-4 stroke-[3]" />
              <span>Nova Venda</span>
            </Link>
          </div>
        </div>

        {/* Financial KPI Banner */}
        <div className="grid grid-cols-2 gap-2.5">
          <div className="rounded-2xl border border-emerald-200/90 dark:border-emerald-500/20 bg-white dark:bg-[#0a0f1d] p-3 shadow-xs">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-zinc-400">
              <span className="font-medium">Faturado</span>
              <div className="h-6 w-6 rounded-lg bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 flex items-center justify-center">
                <TrendingUp className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
              </div>
            </div>
            <p className="mt-1 text-sm font-bold text-emerald-600 dark:text-emerald-400 truncate">
              {formatCurrency(kpis.valorFaturado)}
            </p>
          </div>

          <div className="rounded-2xl border border-sky-200/90 dark:border-sky-500/20 bg-white dark:bg-[#0a0f1d] p-3 shadow-xs">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-zinc-400">
              <span className="font-medium">Em Negociação</span>
              <div className="h-6 w-6 rounded-lg bg-sky-50 dark:bg-sky-500/15 border border-sky-200 dark:border-sky-500/30 flex items-center justify-center">
                <Clock className="h-3 w-3 text-sky-600 dark:text-[#00e5ff]" />
              </div>
            </div>
            <p className="mt-1 text-sm font-bold text-slate-900 dark:text-[#00e5ff] truncate">
              {formatCurrency(kpis.valorPipeline)}
            </p>
          </div>
        </div>

        {/* Search Bar */}
        <div className="relative flex items-center">
          <div className="pointer-events-none absolute left-3 flex items-center text-slate-400 dark:text-zinc-400">
            <Search className="h-4 w-4" />
          </div>
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Buscar por cliente, número #, vendedor..."
            className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-[#0a0f1d] py-2.5 pl-9 pr-8 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:border-sky-500 dark:focus:border-[#00e5ff] focus:outline-none focus:ring-1 focus:ring-sky-500/30 dark:focus:ring-[#00e5ff]/30 shadow-xs"
          />
          {searchTerm && (
            <button
              onClick={() => setSearchTerm('')}
              className="absolute right-2.5 flex h-5 w-5 items-center justify-center rounded-full bg-slate-200 dark:bg-zinc-800 text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        {/* Horizontal Chips Filter Bar */}
        <div className="flex gap-2 overflow-x-auto pb-1 no-scrollbar select-none">
          {FILTER_CHIPS.map((chip) => {
            const isSelected = activeChip === chip.id;
            const count = counts[chip.id];

            return (
              <button
                key={chip.id}
                onClick={() => {
                  setActiveChip(chip.id);
                  if (chip.id === 'TODAS') {
                    setShowAllCards(true);
                  }
                }}
                className={cn(
                  'flex items-center gap-1.5 whitespace-nowrap rounded-xl px-3 py-1.5 text-xs font-semibold transition-all active:scale-95 cursor-pointer border shadow-xs',
                  isSelected
                    ? 'bg-sky-500/10 text-sky-700 dark:bg-[#00e5ff]/15 dark:text-[#00e5ff] border-sky-300 dark:border-[#00e5ff]/40 dark:shadow-[0_0_12px_rgba(0,229,255,0.2)]'
                    : 'bg-white dark:bg-[#0a0f1d] text-slate-600 dark:text-zinc-400 border-slate-200 dark:border-zinc-800 hover:border-slate-300 dark:hover:border-zinc-700'
                )}
              >
                <span>{chip.label}</span>
                <span
                  className={cn(
                    'rounded-full px-1.5 py-0.2 text-[10px]',
                    isSelected
                      ? 'bg-sky-600 text-white dark:bg-[#00e5ff] dark:text-black font-bold'
                      : 'bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-zinc-400'
                  )}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Sales Cards List */}
        <div className="pt-1 space-y-3">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-12 space-y-2 text-slate-500 dark:text-zinc-400">
              <Loader2 className="h-6 w-6 animate-spin text-sky-600 dark:text-[#00e5ff]" />
              <span className="text-xs">Carregando vendas...</span>
            </div>
          ) : filteredVendas.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-[#0a0f1d] p-8 text-center text-slate-500 dark:text-zinc-400 space-y-3 shadow-sm">
              <FolderOpen className="h-10 w-10 mx-auto text-slate-400 dark:text-zinc-600" />
              <div>
                <p className="text-sm font-bold text-slate-900 dark:text-white">Nenhuma venda encontrada</p>
                <p className="text-xs text-slate-500 dark:text-zinc-500 mt-0.5">
                  {searchTerm
                    ? 'Tente ajustar os termos da sua pesquisa.'
                    : 'Não há registros para o filtro selecionado.'}
                </p>
              </div>
              <Link
                href="/mobile/vendas/nova"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-[#00e5ff] via-[#38bdf8] to-[#0284c7] text-black text-xs font-bold shadow-md"
              >
                <Plus className="h-4 w-4" />
                <span>Iniciar Nova Venda</span>
              </Link>
            </div>
          ) : (
            <>
              {activeChip === 'ULTIMAS_7' && (
                <div className="flex items-center justify-between px-1 text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                  <span className="flex items-center gap-1">
                    <Sparkles className="h-3 w-3 text-sky-600 dark:text-[#00e5ff]" />
                    7 Vendas Mais Recentes
                  </span>
                  {vendas.length > 7 && (
                    <button
                      onClick={() => {
                        setActiveChip('TODAS');
                        setShowAllCards(true);
                      }}
                      className="text-sky-600 dark:text-[#00e5ff] hover:underline flex items-center gap-0.5 cursor-pointer font-bold"
                    >
                      <span>Ver todas ({vendas.length})</span>
                      <ArrowRight className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )}

              <div className="space-y-3">
                {filteredVendas.map((venda) => (
                  <VendaMobileCard
                    key={venda.id}
                    venda={venda}
                    onSelect={handleSelectVenda}
                    onPrint={handlePrintPdf}
                  />
                ))}
              </div>

              {/* Toggle to view all if showing initial 7 */}
              {activeChip === 'TODAS' && !showAllCards && vendas.length > 7 && (
                <div className="pt-2 text-center">
                  <button
                    onClick={() => setShowAllCards(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-xs font-semibold text-sky-600 dark:text-[#00e5ff] active:scale-95 transition-all shadow-xs cursor-pointer"
                  >
                    <span>Carregar todas as {vendas.length} vendas</span>
                    <ChevronDown className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Venda Detail Drawer */}
      <VendaMobileDetailDrawer
        venda={selectedVenda}
        isOpen={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        onStatusUpdated={loadData}
      />
    </div>
  );
}
