'use client';

import * as React from 'react';
import {
  UserCog,
  Plus,
  Search,
  Filter,
  Download,
  CheckCircle2,
  XCircle,
  RefreshCw,
} from 'lucide-react';
import { PageHeader } from '@/components/layout/page-header';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { brl } from '@/lib/utils/format';
import {
  getVendedoresAction,
  type VendedorListItem,
  type VendedorMetrics,
} from '@/app/actions/vendedores';

export default function RepresentantesPage() {
  const [search, setSearch] = React.useState('');
  const [vendedores, setVendedores] = React.useState<VendedorListItem[]>([]);
  const [metrics, setMetrics] = React.useState<VendedorMetrics>({
    total: 0,
    ativos: 0,
    inativos: 0,
    totalVendasMes: 0,
    totalComissoesMes: 0,
  });
  const [isLoading, setIsLoading] = React.useState(true);

  const fetchData = React.useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await getVendedoresAction();
      if (res.success) {
        setVendedores(res.data);
        setMetrics(res.metrics);
      }
    } catch (err) {
      console.error('Erro ao carregar representantes:', err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  React.useEffect(() => {
    fetchData();
  }, [fetchData]);

  const filteredReps = vendedores.filter((r) => {
    const term = search.toLowerCase();
    return (
      r.nome.toLowerCase().includes(term) ||
      (r.apelido && r.apelido.toLowerCase().includes(term)) ||
      (r.email && r.email.toLowerCase().includes(term)) ||
      (r.telefone && r.telefone.includes(term))
    );
  });

  return (
    <div className="space-y-4 sm:space-y-4.5 animate-in fade-in duration-300">
      <PageHeader
        title="Representantes Comerciais"
        subtitle="Gestão de vendedores, metas de vendas e controle de comissões"
        icon={UserCog}
        badge="Comercial"
        badgeVariant="accent"
        breadcrumbs={[
          { label: 'Início', href: '/dashboard' },
          { label: 'Cadastros' },
          { label: 'Representantes' },
        ]}
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={fetchData}
              disabled={isLoading}
              className="gap-1.5 text-xs"
            >
              <RefreshCw size={14} className={isLoading ? 'animate-spin' : ''} />
              <span>Atualizar</span>
            </Button>
            <Button className="gap-2 text-xs">
              <Plus size={16} />
              <span>Novo Representante</span>
            </Button>
          </div>
        }
      />

      {/* Summary Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-4 border border-border bg-surface p-4 shadow-xs">
          <span className="text-xs xl:text-[13px] text-fg-muted font-medium">Equipe Comercial</span>
          <div className="flex items-baseline gap-2 mt-1">
            <span className="font-mono text-xl font-bold text-fg-primary">
              {metrics.total} {metrics.total === 1 ? 'Vendedor' : 'Vendedores'}
            </span>
            <span className="text-[11px] xl:text-xs font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full">
              {metrics.ativos} {metrics.ativos === 1 ? 'ativo' : 'ativos'}
            </span>
          </div>
        </div>

        <div className="rounded-4 border border-border bg-surface p-4 shadow-xs">
          <span className="text-xs xl:text-[13px] text-fg-muted font-medium">Faturamento da Equipe (Mês)</span>
          <div className="flex items-baseline gap-2 mt-1">
            <span className="font-mono text-xl font-bold text-fg-primary">
              {brl(metrics.totalVendasMes, false)}
            </span>
            <span className="text-[11px] xl:text-xs font-semibold text-accent-9 bg-accent-9/10 px-2 py-0.5 rounded-full">
              Mês atual
            </span>
          </div>
        </div>

        <div className="rounded-4 border border-border bg-surface p-4 shadow-xs">
          <span className="text-xs xl:text-[13px] text-fg-muted font-medium">Total Comissões Provisionadas</span>
          <div className="flex items-baseline gap-2 mt-1">
            <span className="font-mono text-xl font-bold text-emerald-600 dark:text-emerald-400">
              {brl(metrics.totalComissoesMes, false)}
            </span>
            <span className="text-[11px] xl:text-xs font-semibold text-fg-muted">provisionado</span>
          </div>
        </div>
      </div>

      {/* Main Table Container */}
      <div className="rounded-4 border border-border bg-surface p-4 xl:p-5 shadow-xs">
        {/* Filter & Search Bar */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 mb-4">
          <div className="relative w-full sm:w-80">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-muted" />
            <Input
              placeholder="Buscar por nome, apelido, email..."
              className="pl-9 h-10 text-xs xl:text-[13px]"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
            <Button variant="outline" size="sm" className="gap-1.5 h-10 px-4 text-xs xl:text-[13px] text-fg-secondary cursor-pointer">
              <Download size={14} />
              <span>Relatório</span>
            </Button>
          </div>
        </div>

        {/* Representatives Table */}
        <div className="overflow-x-auto rounded-3 border border-border">
          <table className="w-full text-left text-xs xl:text-[13px]">
            <thead className="bg-brand-50 border-b border-border text-fg-muted font-semibold uppercase tracking-wider text-[11px] xl:text-xs">
              <tr>
                <th className="px-4 py-3">Código / Nome</th>
                <th className="px-4 py-3 hidden md:table-cell">Contato</th>
                <th className="px-4 py-3 text-center hidden lg:table-cell">Taxa Comissão</th>
                <th className="px-4 py-3 text-right hidden sm:table-cell">Vendas do Mês</th>
                <th className="px-4 py-3 text-right">Comissão Estimada</th>
                <th className="px-4 py-3 text-center">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {isLoading ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-fg-muted text-xs normal-case">
                    Carregando representantes comerciais...
                  </td>
                </tr>
              ) : filteredReps.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-fg-muted text-xs normal-case">
                    Nenhum representante comercial encontrado.
                  </td>
                </tr>
              ) : (
                filteredReps.map((r) => {
                  const comissaoPct = parseFloat(r.comissaoPercentual || '0');

                  return (
                    <tr key={r.id} className="hover:bg-brand-50/60 transition-colors">
                      <td className="px-4 py-2.5 font-medium text-fg-primary">
                        <div className="flex items-center gap-2.5">
                          <div className="flex h-7 w-7 items-center justify-center rounded-2 bg-brand-100 text-fg-secondary shrink-0 font-bold text-xs">
                            {r.nome.slice(0, 2).toUpperCase()}
                          </div>
                          <div>
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-xs font-bold text-accent-9">
                                #{String(r.codigo).padStart(3, '0')}
                              </span>
                              <span className="font-bold text-fg-primary">
                                {r.nome}
                              </span>
                            </div>
                            {r.apelido && (
                              <p className="text-[11px] text-fg-muted font-medium">
                                Conhecido como: {r.apelido}
                              </p>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-fg-secondary hidden md:table-cell">
                        <div>{r.email || '—'}</div>
                        {r.telefone && (
                          <div className="text-[11px] text-fg-muted font-mono">{r.telefone}</div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-center font-bold text-accent-9 hidden lg:table-cell">
                        {comissaoPct > 0 ? `${comissaoPct.toFixed(1)}%` : '3.0% (Padrão)'}
                      </td>
                      <td className="px-4 py-2.5 text-right font-bold font-mono text-fg-primary hidden sm:table-cell">
                        {brl(r.salesMonth, false)}
                        <span className="block text-[11px] text-fg-muted font-normal">
                          {r.salesCount} {r.salesCount === 1 ? 'pedido' : 'pedidos'}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right font-bold font-mono text-emerald-600 dark:text-emerald-400">
                        {brl(r.commissionMonth, false)}
                      </td>
                      <td className="px-4 py-2.5 text-center">
                        {r.ativo ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[11px] xl:text-xs font-bold text-emerald-600 dark:text-emerald-400">
                            <CheckCircle2 size={12} />
                            Ativo
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-brand-100 px-2.5 py-0.5 text-[11px] xl:text-xs font-bold text-fg-muted">
                            <XCircle size={12} />
                            Inativo
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
