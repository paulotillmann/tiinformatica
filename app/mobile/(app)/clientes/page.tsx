'use client';

import { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { MobileHeader } from '@/components/mobile/mobile-header';
import { ClienteMobileCard } from '@/components/mobile/cliente-mobile-card';
import { getClientesAction } from '@/app/actions/clientes';
import type { Cliente } from '@/db/schema/clientes';
import {
  Users,
  UserPlus,
  Search,
  X,
  RefreshCw,
  Loader2,
  FolderOpen,
  ChevronLeft,
  ChevronRight,
  Building,
  User,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils/cn';

const PAGE_SIZE = 10;
type FilterType = 'TODOS' | 'PF' | 'PJ';

export default function MobileClientesPage() {
  const [loading, setLoading] = useState(true);
  const [clientes, setClientes] = useState<Cliente[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterType, setFilterType] = useState<FilterType>('TODOS');
  const [currentPage, setCurrentPage] = useState(1);

  async function loadData() {
    setLoading(true);
    try {
      const res = await getClientesAction();
      if (res.success && res.data) {
        setClientes(res.data);
      } else if (res.error) {
        toast.error(res.error);
      }
    } catch {
      toast.error('Erro ao consultar clientes.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData();
  }, []);

  // Reset page to 1 when search or filter changes
  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, filterType]);

  // Filter clients
  const filteredClientes = useMemo(() => {
    let list = [...clientes];

    // Filter by type
    if (filterType !== 'TODOS') {
      list = list.filter((c) => c.tipoPessoa === filterType);
    }

    // Filter by search query (name, fantasy, document, code)
    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase();
      list = list.filter((c) => {
        const matchName = c.nomeRazaoSocial?.toLowerCase().includes(q);
        const matchFantasy = c.nomeFantasia?.toLowerCase().includes(q);
        const matchDoc = c.cpfCnpj?.toLowerCase().includes(q);
        const matchCode = String(c.codigo ?? '').includes(q);
        const matchCity = c.cidade?.toLowerCase().includes(q);
        return matchName || matchFantasy || matchDoc || matchCode || matchCity;
      });
    }

    return list;
  }, [clientes, filterType, searchTerm]);

  // Pagination calculations
  const totalPages = Math.max(1, Math.ceil(filteredClientes.length / PAGE_SIZE));
  const paginatedClientes = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filteredClientes.slice(start, start + PAGE_SIZE);
  }, [filteredClientes, currentPage]);

  const counts = useMemo(() => {
    return {
      TODOS: clientes.length,
      PF: clientes.filter((c) => c.tipoPessoa === 'PF').length,
      PJ: clientes.filter((c) => c.tipoPessoa === 'PJ').length,
    };
  }, [clientes]);

  return (
    <div className="flex-1 flex flex-col">
      <MobileHeader />

      <div className="px-4 py-3 space-y-3.5">
        {/* Title Bar with New Client Button */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-lg font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2">
              <Users className="h-5 w-5 text-sky-600 dark:text-[#00e5ff]" />
              Clientes
            </h1>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              {filteredClientes.length} {filteredClientes.length === 1 ? 'cliente encontrado' : 'clientes encontrados'}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={loadData}
              disabled={loading}
              className="flex h-9 w-9 items-center justify-center rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-white active:scale-95 transition-all shadow-xs cursor-pointer"
              title="Recarregar lista"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>

            {/* Botão de Cadastrar Cliente */}
            <Link
              href="/mobile/clientes/novo"
              className="flex h-9 items-center gap-1.5 px-3 rounded-xl bg-gradient-to-r from-[#00e5ff] via-[#38bdf8] to-[#0284c7] text-black font-bold text-xs shadow-md active:scale-95 transition-all"
            >
              <UserPlus className="h-4 w-4 stroke-[2.5]" />
              <span>Novo Cliente</span>
            </Link>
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
            placeholder="Buscar por nome, documento, código..."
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

        {/* Filter Chips (Todos, PF, PJ) */}
        <div className="flex gap-2 select-none">
          {(
            [
              { id: 'TODOS', label: 'Todos', icon: Users, count: counts.TODOS },
              { id: 'PF', label: 'Pessoa Física', icon: User, count: counts.PF },
              { id: 'PJ', label: 'Pessoa Jurídica', icon: Building, count: counts.PJ },
            ] as const
          ).map((chip) => {
            const isSelected = filterType === chip.id;
            const Icon = chip.icon;

            return (
              <button
                key={chip.id}
                onClick={() => setFilterType(chip.id)}
                className={cn(
                  'flex-1 flex items-center justify-center gap-1.5 rounded-xl py-2 px-2 text-xs font-semibold transition-all active:scale-95 cursor-pointer border shadow-xs',
                  isSelected
                    ? 'bg-sky-500/10 text-sky-700 dark:bg-[#00e5ff]/15 dark:text-[#00e5ff] border-sky-300 dark:border-[#00e5ff]/40 dark:shadow-[0_0_12px_rgba(0,229,255,0.2)] font-bold'
                    : 'bg-white dark:bg-[#0a0f1d] text-slate-600 dark:text-zinc-400 border-slate-200 dark:border-zinc-800 hover:border-slate-300'
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{chip.label}</span>
                <span
                  className={cn(
                    'rounded-full px-1.5 py-0.2 text-[10px]',
                    isSelected
                      ? 'bg-sky-600 text-white dark:bg-[#00e5ff] dark:text-black font-bold'
                      : 'bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-zinc-400'
                  )}
                >
                  {chip.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Clients List */}
        <div className="pt-1 space-y-3">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-12 space-y-2 text-slate-500 dark:text-zinc-400">
              <Loader2 className="h-6 w-6 animate-spin text-sky-600 dark:text-[#00e5ff]" />
              <span className="text-xs">Carregando clientes...</span>
            </div>
          ) : filteredClientes.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-[#0a0f1d] p-8 text-center text-slate-500 dark:text-zinc-400 space-y-3 shadow-sm">
              <FolderOpen className="h-10 w-10 mx-auto text-slate-400 dark:text-zinc-600" />
              <div>
                <p className="text-sm font-bold text-slate-900 dark:text-white">Nenhum cliente encontrado</p>
                <p className="text-xs text-slate-500 dark:text-zinc-500 mt-0.5">
                  {searchTerm
                    ? 'Tente ajustar os termos da sua pesquisa.'
                    : 'Não há clientes cadastrados para este filtro.'}
                </p>
              </div>
              <Link
                href="/mobile/clientes/novo"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-[#00e5ff] via-[#38bdf8] to-[#0284c7] text-black text-xs font-bold shadow-md"
              >
                <UserPlus className="h-4 w-4" />
                <span>Cadastrar Novo Cliente</span>
              </Link>
            </div>
          ) : (
            <>
              {/* Cards Grid */}
              <div className="space-y-3">
                {paginatedClientes.map((cliente) => (
                  <ClienteMobileCard key={cliente.id} cliente={cliente} />
                ))}
              </div>

              {/* Pagination Controls (10 records per page) */}
              {totalPages > 1 && (
                <div className="pt-3 pb-2 flex items-center justify-between text-xs">
                  <button
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    disabled={currentPage === 1}
                    className="flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-[#0a0f1d] text-slate-700 dark:text-zinc-300 disabled:opacity-40 active:scale-95 transition-all shadow-xs cursor-pointer font-semibold"
                  >
                    <ChevronLeft className="h-4 w-4" />
                    <span>Anterior</span>
                  </button>

                  <span className="text-xs font-medium text-slate-500 dark:text-zinc-400">
                    Página <strong className="text-slate-900 dark:text-white font-bold">{currentPage}</strong> de {totalPages}
                  </span>

                  <button
                    onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    disabled={currentPage === totalPages}
                    className="flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-[#0a0f1d] text-slate-700 dark:text-zinc-300 disabled:opacity-40 active:scale-95 transition-all shadow-xs cursor-pointer font-semibold"
                  >
                    <span>Próxima</span>
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
