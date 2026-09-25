'use client';

import * as React from 'react';
import {
  Users,
  Search,
  Download,
  Filter,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Clock,
  Shield,
  Activity,
  RefreshCw,
  Edit2,
  Ban,
  UserCheck,
  Building2,
  User,
  Plus,
  FileSpreadsheet,
  Database,
  MapPin,
} from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import type { Cliente } from '@/db/schema/clientes';
import { formatCurrencyBRL } from '@/lib/utils/masks-and-validators';
import PremiumRibbon from '@/components/shadcn-space/pagination/pagination-02';

export interface ClientTableProps {
  clients: Cliente[];
  isLoading: boolean;
  isRefreshing: boolean;
  onRefresh: () => void;
  onNewClient: () => void;
  onEditClient: (client: Cliente) => void;
  onInactivateClient: (client: Cliente) => void;
}

export function ClientTable({
  clients,
  isLoading,
  isRefreshing,
  onRefresh,
  onNewClient,
  onEditClient,
  onInactivateClient,
}: ClientTableProps) {
  const [searchTerm, setSearchTerm] = React.useState('');
  const [tipoFilter, setTipoFilter] = React.useState<string>('todos');
  const [statusFilter, setStatusFilter] = React.useState<string>('todos');
  const [ufFilter, setUfFilter] = React.useState<string>('todos');

  const [currentPage, setCurrentPage] = React.useState(1);
  const PAGE_SIZE = 20;

  // Reset de página ao alterar filtros ou busca
  React.useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, tipoFilter, statusFilter, ufFilter]);

  // Lista única de UFs presentes na base
  const availableUfs = React.useMemo(() => {
    const set = new Set<string>();
    clients.forEach((c) => {
      if (c.estado) set.add(c.estado.toUpperCase());
    });
    return Array.from(set).sort();
  }, [clients]);

  // Filtragem dos clientes
  const filteredClients = React.useMemo(() => {
    const searchLower = searchTerm.toLowerCase().trim();
    return clients.filter((c) => {
      const matchesSearch =
        !searchLower ||
        c.nomeRazaoSocial.toLowerCase().includes(searchLower) ||
        (c.nomeFantasia && c.nomeFantasia.toLowerCase().includes(searchLower)) ||
        (c.nomeContato && c.nomeContato.toLowerCase().includes(searchLower)) ||
        (c.cpfCnpj && c.cpfCnpj.includes(searchLower)) ||
        (c.cidade && c.cidade.toLowerCase().includes(searchLower)) ||
        (c.email && c.email.toLowerCase().includes(searchLower)) ||
        String(c.codigo).includes(searchLower);

      const matchesTipo = tipoFilter === 'todos' || c.tipoPessoa === tipoFilter;
      const matchesStatus =
        statusFilter === 'todos' ||
        (statusFilter === 'ativos' && c.ativo) ||
        (statusFilter === 'inativos' && !c.ativo);
      const matchesUf = ufFilter === 'todos' || c.estado?.toUpperCase() === ufFilter;

      return matchesSearch && matchesTipo && matchesStatus && matchesUf;
    });
  }, [clients, searchTerm, tipoFilter, statusFilter, ufFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredClients.length / PAGE_SIZE));

  React.useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const paginatedClients = React.useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filteredClients.slice(start, start + PAGE_SIZE);
  }, [filteredClients, currentPage]);

  // Exportar para CSV
  const handleExportCSV = () => {
    if (filteredClients.length === 0) return;

    const headers = [
      'Codigo',
      'Tipo',
      'Razao_Social',
      'Nome_Fantasia',
      'CPF_CNPJ',
      'RG_IE',
      'Cidade',
      'UF',
      'Telefone',
      'Celular',
      'Email',
      'Limite_Credito',
      'Status',
    ];

    const rows = filteredClients.map((c) => [
      c.codigo,
      c.tipoPessoa,
      `"${c.nomeRazaoSocial.replace(/"/g, '""')}"`,
      `"${(c.nomeFantasia || '').replace(/"/g, '""')}"`,
      c.cpfCnpj || '',
      c.rgIe || '',
      `"${(c.cidade || '').replace(/"/g, '""')}"`,
      c.estado || '',
      c.telefone || '',
      c.celular || '',
      c.email || '',
      c.limiteCredito || '0.00',
      c.ativo ? 'Ativo' : 'Inativo',
    ]);

    const csvContent =
      'data:text/csv;charset=utf-8,\uFEFF' +
      [headers.join(';'), ...rows.map((e) => e.join(';'))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `clientes_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="space-y-4">
      {/* Header Controls Bar (Estilo Trilha de Auditoria) */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-4 bg-brand-50 border border-border">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-3 bg-brand-200 text-fg-primary">
            <Users size={20} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="font-display text-tgph-3 font-bold text-fg-primary">
                Cadastro Geral de Clientes
              </h3>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[9pt] font-semibold text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                <Database size={10} />
                Supabase clientes
              </span>
            </div>
            <p className="text-tgph-1 text-fg-muted mt-0.5">
              Gestão cadastral, limites de crédito, contatos e dados fiscais de pessoas físicas e jurídicas.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap">
          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading || isRefreshing}
            className="inline-flex items-center gap-1.5 rounded-3 border border-border bg-surface px-3 py-1.5 text-xs xl:text-sm font-semibold text-fg-secondary hover:bg-brand-100 transition-colors disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw size={14} className={cn(isRefreshing && 'animate-spin text-accent-9')} />
            <span>{isRefreshing ? 'Atualizando...' : 'Atualizar'}</span>
          </button>

          <button
            type="button"
            onClick={handleExportCSV}
            disabled={filteredClients.length === 0}
            className="inline-flex items-center gap-1.5 rounded-3 border border-border bg-surface px-3 py-1.5 text-xs xl:text-sm font-semibold text-fg-secondary hover:bg-brand-100 transition-colors disabled:opacity-50 cursor-pointer"
          >
            <Download size={14} />
            <span>Exportar CSV</span>
          </button>

          <button
            type="button"
            onClick={onNewClient}
            className="inline-flex items-center gap-1.5 rounded-3 bg-gradient-to-r from-sky-600 via-blue-600 to-sky-700 py-1.5 px-3.5 text-xs xl:text-sm font-semibold text-white shadow-sm hover:opacity-95 active:scale-[0.99] transition-all cursor-pointer"
          >
            <Plus size={15} />
            <span>Novo Cliente</span>
          </button>
        </div>
      </div>

      {/* Search & Filter Dropdowns */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[260px] max-w-lg">
          <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-fg-muted" />
          <input
            type="text"
            placeholder="Buscar por razão social, CNPJ/CPF, código ou cidade..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="h-10 w-full rounded-3 border border-border bg-surface pl-9.5 pr-3.5 text-xs lg:text-sm text-fg-primary placeholder:text-fg-muted focus:border-accent-9 focus:ring-1 focus:ring-accent-9"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Tipo de Pessoa */}
          <select
            value={tipoFilter}
            onChange={(e) => setTipoFilter(e.target.value)}
            className="h-10 rounded-3 border border-border bg-surface px-3 text-xs lg:text-sm text-fg-primary focus:border-accent-9 font-medium"
          >
            <option value="todos">Todos os Tipos (PF / PJ)</option>
            <option value="PJ">Pessoa Jurídica (PJ)</option>
            <option value="PF">Pessoa Física (PF)</option>
          </select>

          {/* Status */}
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-10 rounded-3 border border-border bg-surface px-3 text-xs lg:text-sm text-fg-primary focus:border-accent-9 font-medium"
          >
            <option value="todos">Todos os Status</option>
            <option value="ativos">Apenas Ativos</option>
            <option value="inativos">Apenas Inativos</option>
          </select>

          {/* UF */}
          <select
            value={ufFilter}
            onChange={(e) => setUfFilter(e.target.value)}
            className="h-10 rounded-3 border border-border bg-surface px-3 text-xs lg:text-sm text-fg-primary focus:border-accent-9 font-medium"
          >
            <option value="todos">Todas as UFs ({availableUfs.length})</option>
            {availableUfs.map((uf) => (
              <option key={uf} value={uf}>
                UF: {uf}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Grid Table */}
      <div className="overflow-x-auto rounded-4 border border-border bg-surface shadow-sm">
        <table className="w-full text-left">
          <thead>
            <tr className="border-b border-border/70 bg-surface-subtle text-[11px] xl:text-xs font-bold uppercase tracking-wider text-fg-muted whitespace-nowrap">
              <th className="py-2 px-2 xl:py-2.5 xl:px-3 text-fg-muted w-14">Cód</th>
              <th className="py-2 px-2 xl:py-2.5 xl:px-3 text-fg-muted">Cliente / Razão Social</th>
              <th className="py-2 px-2 xl:py-2.5 xl:px-3 text-fg-muted">Documento (CNPJ / CPF)</th>
              <th className="hidden xl:table-cell py-2 px-2 xl:py-2.5 xl:px-3 text-fg-muted">Contato Principal</th>
              <th className="hidden 2xl:table-cell py-2 px-2 xl:py-2.5 xl:px-3 text-fg-muted">Cidade / UF</th>
              <th className="py-2 px-2 xl:py-2.5 xl:px-3 text-fg-muted text-right">Limite Crédito</th>
              <th className="py-2 px-2 xl:py-2.5 xl:px-3 text-fg-muted text-center">Status</th>
              <th className="py-2 px-2 xl:py-2.5 xl:px-3 text-fg-muted text-right">Ações</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/40">
            {isLoading ? (
              Array.from({ length: 6 }).map((_, idx) => (
                <tr key={idx} className="animate-pulse">
                  <td className="py-2 px-2 xl:py-2.5 xl:px-3"><div className="h-4 w-8 bg-brand-200/60 rounded" /></td>
                  <td className="py-2 px-2 xl:py-2.5 xl:px-3"><div className="h-4 w-44 bg-brand-200/60 rounded" /></td>
                  <td className="py-2 px-2 xl:py-2.5 xl:px-3"><div className="h-4 w-28 bg-brand-200/60 rounded" /></td>
                  <td className="hidden xl:table-cell py-2 px-2 xl:py-2.5 xl:px-3"><div className="h-4 w-28 bg-brand-200/60 rounded" /></td>
                  <td className="hidden 2xl:table-cell py-2 px-2 xl:py-2.5 xl:px-3"><div className="h-4 w-20 bg-brand-200/60 rounded" /></td>
                  <td className="py-2 px-2 xl:py-2.5 xl:px-3 text-right"><div className="h-4 w-16 bg-brand-200/60 rounded ml-auto" /></td>
                  <td className="py-2 px-2 xl:py-2.5 xl:px-3 text-center"><div className="h-5 w-14 bg-brand-200/60 rounded-full mx-auto" /></td>
                  <td className="py-2 px-2 xl:py-2.5 xl:px-3 text-right"><div className="h-5 w-16 bg-brand-200/60 rounded ml-auto" /></td>
                </tr>
              ))
            ) : paginatedClients.length > 0 ? (
              paginatedClients.map((client) => {
                return (
                  <tr
                    key={client.id}
                    className="hover:bg-brand-50/80 transition-colors group text-xs xl:text-[13px] whitespace-nowrap"
                  >
                    {/* Código */}
                    <td className="py-2 px-2 xl:py-2.5 xl:px-3 font-mono font-bold text-fg-muted whitespace-nowrap text-xs">
                      #{client.codigo}
                    </td>

                    {/* Razão Social & Fantasia */}
                    <td className="py-2 px-2 xl:py-2.5 xl:px-3 max-w-[150px] md:max-w-[200px] xl:max-w-[260px] 2xl:max-w-[320px]">
                      <div className="flex items-center gap-2">
                        <div className="flex h-6.5 w-6.5 items-center justify-center rounded-2 bg-brand-200 text-fg-secondary shrink-0">
                          {client.tipoPessoa === 'PJ' ? (
                            <Building2 size={13} />
                          ) : (
                            <User size={13} />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-bold text-fg-primary text-xs xl:text-[13px] uppercase truncate block" title={client.nomeRazaoSocial}>
                              {client.nomeRazaoSocial}
                            </span>
                            <span className="rounded bg-brand-100 px-1 py-0.2 text-[9px] font-black text-fg-muted shrink-0">
                              {client.tipoPessoa}
                            </span>
                          </div>
                          {client.nomeFantasia && (
                            <span className="text-[10.5px] xl:text-[11px] text-fg-muted font-normal uppercase truncate block" title={client.nomeFantasia}>
                              {client.nomeFantasia}
                            </span>
                          )}
                        </div>
                      </div>
                    </td>

                    {/* Documento */}
                    <td className="py-2 px-2 xl:py-2.5 xl:px-3 font-mono text-xs xl:text-[13px] text-fg-secondary whitespace-nowrap">
                      {client.cpfCnpj || <span className="text-fg-muted font-sans italic text-[11px]">Não inf.</span>}
                      {client.rgIe && (
                        <span className="block text-[10px] xl:text-[10.5px] text-fg-muted font-mono leading-tight">
                          IE/RG: {client.rgIe}
                        </span>
                      )}
                    </td>

                    {/* Contato (Oculto em telas menores que xl) */}
                    <td className="hidden xl:table-cell py-2 px-2 xl:py-2.5 xl:px-3 text-xs xl:text-[13px] whitespace-nowrap max-w-[180px]">
                      {client.nomeContato && (
                        <div className="font-bold text-fg-primary text-[11.5px] xl:text-xs uppercase truncate" title={client.nomeContato}>
                          {client.nomeContato}
                        </div>
                      )}
                      <div className={cn("text-fg-secondary text-xs", !client.nomeContato && "font-semibold text-fg-primary")}>
                        {client.celular || client.telefone || (
                          <span className="text-fg-muted font-normal text-[11px]">Sem telefone</span>
                        )}
                      </div>
                      {client.email && (
                        <div className="text-[10.5px] xl:text-[11px] text-fg-muted lowercase font-normal truncate" title={client.email}>
                          {client.email}
                        </div>
                      )}
                    </td>

                    {/* Cidade / UF (Oculto em telas menores que 2xl) */}
                    <td className="hidden 2xl:table-cell py-2 px-2 xl:py-2.5 xl:px-3 text-fg-muted text-[11.5px] xl:text-xs uppercase whitespace-nowrap">
                      {client.cidade ? (
                        <span>
                          {client.cidade} {client.estado ? `/ ${client.estado}` : ''}
                        </span>
                      ) : (
                        <span className="italic text-[11px]">Não informado</span>
                      )}
                    </td>

                    {/* Limite de Crédito */}
                    <td className="py-2 px-2 xl:py-2.5 xl:px-3 text-right font-mono font-bold text-fg-primary text-xs xl:text-[13px] whitespace-nowrap">
                      {formatCurrencyBRL(client.limiteCredito)}
                    </td>

                    {/* Status */}
                    <td className="py-2 px-2 xl:py-2.5 xl:px-3 text-center whitespace-nowrap">
                      {client.ativo ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                          <CheckCircle2 size={11} />
                          Ativo
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/10 px-2 py-0.5 text-[11px] font-bold text-rose-600 dark:text-rose-400">
                          <Ban size={11} />
                          Inativo
                        </span>
                      )}
                    </td>

                    {/* Botões de Ação */}
                    <td className="py-2 px-2 xl:py-2.5 xl:px-3 text-right whitespace-nowrap">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => onEditClient(client)}
                          className="flex h-7 w-7 items-center justify-center rounded-2 bg-brand-100 text-fg-secondary hover:text-accent-9 hover:bg-brand-200 transition-colors cursor-pointer"
                          title="Editar Cadastro"
                        >
                          <Edit2 size={13} />
                        </button>

                        <button
                          type="button"
                          onClick={() => onInactivateClient(client)}
                          className={cn(
                            'flex h-7 w-7 items-center justify-center rounded-2 transition-colors cursor-pointer',
                            client.ativo
                              ? 'bg-rose-500/10 text-rose-600 hover:bg-rose-500/20'
                              : 'bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/20',
                          )}
                          title={client.ativo ? 'Inativar Cliente' : 'Reativar Cliente'}
                        >
                          {client.ativo ? <Ban size={13} /> : <UserCheck size={13} />}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            ) : (
              <tr>
                <td colSpan={8} className="py-12 text-center text-xs lg:text-sm text-fg-muted">
                  <div className="flex flex-col items-center justify-center gap-2">
                    <Users size={36} className="text-fg-muted/40" />
                    <p className="font-semibold text-fg-primary text-sm lg:text-base">Nenhum cliente encontrado</p>
                    <p className="text-xs lg:text-sm text-fg-muted">
                      Tente ajustar os filtros ou clique em &quot;Novo Cliente&quot; para cadastrar.
                    </p>
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination Ribbon */}
      {totalPages > 1 && (
        <div className="flex justify-end py-2">
          <PremiumRibbon
            activePage={currentPage}
            totalPages={totalPages}
            onPageChange={(page) => setCurrentPage(page)}
          />
        </div>
      )}

      {/* Rodapé com Informações */}
      <div className="flex flex-col sm:flex-row items-center justify-between text-xs text-fg-muted pt-2 border-t border-border/50 gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span>
            Exibindo <strong>{paginatedClients.length}</strong> de <strong>{filteredClients.length}</strong> clientes filtrados (Total: <strong>{clients.length}</strong>)
          </span>
          <span className="inline-block h-1 w-1 rounded-full bg-border" />
          <span>
            Página <strong>{currentPage}</strong> de <strong>{totalPages}</strong>
          </span>
        </div>
        <div className="flex items-center gap-3">
          <span>Ordenação: <strong>Mais recentes primeiro</strong></span>
        </div>
      </div>
    </div>
  );
}
