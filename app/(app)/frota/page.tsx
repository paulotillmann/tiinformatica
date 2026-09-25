'use client';

import * as React from 'react';
import {
  Truck,
  Plus,
  Search,
  Filter,
  Download,
  MapPin,
  Fuel,
  Gauge,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import { PageHeader } from '@/components/layout/page-header';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export default function FrotaPage() {
  const [search, setSearch] = React.useState('');

  const FLEET_SAMPLE = [
    {
      id: '1',
      plate: 'IXZ-4E82',
      vehicle: 'Fiat Fiorino Endurance 1.4 EVO',
      driver: 'Rodrigo Medeiros',
      status: 'Em Trânsito',
      odometer: '48.250 km',
      fuel: '85%',
      route: 'Entregas Zona Norte / POA',
    },
    {
      id: '2',
      plate: 'JBL-9A14',
      vehicle: 'Renault Master Furgão L3H2',
      driver: 'Tiago Dornelles',
      status: 'Disponível',
      odometer: '92.110 km',
      fuel: '100%',
      route: 'Pátio Central TI Informática',
    },
    {
      id: '3',
      plate: 'KLO-2D99',
      vehicle: 'Chevrolet Montana 1.2 Turbo',
      driver: 'Mateus Silveira',
      status: 'Em Trânsito',
      odometer: '18.400 km',
      fuel: '60%',
      route: 'Atendimento Técnico Caxias do Sul',
    },
    {
      id: '4',
      plate: 'HYT-7B33',
      vehicle: 'Volkswagen Saveiro Robust 1.6',
      driver: 'Oficina Autorizada',
      status: 'Manutenção',
      odometer: '124.800 km',
      fuel: '40%',
      route: 'Revisão Preventiva Freios',
    },
  ];

  const filteredFleet = FLEET_SAMPLE.filter(
    (f) =>
      f.vehicle.toLowerCase().includes(search.toLowerCase()) ||
      f.plate.toLowerCase().includes(search.toLowerCase()) ||
      f.driver.toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <div className="space-y-4 sm:space-y-4.5 animate-in fade-in duration-300">
      <PageHeader
        title="Controle de Frota & Logística"
        subtitle="Gestão de veículos corporativos, rotas de entregas e manutenções preventivas"
        icon={Truck}
        badge="Logística"
        badgeVariant="info"
        breadcrumbs={[
          { label: 'Início', href: '/dashboard' },
          { label: 'Logística' },
          { label: 'Frota' },
        ]}
        actions={
          <Button className="gap-2">
            <Plus size={16} />
            <span>Novo Veículo</span>
          </Button>
        }
      />

      {/* Summary Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-4 border border-border bg-surface p-4 shadow-xs">
          <span className="text-xs xl:text-[13px] text-fg-muted font-medium">Veículos na Frota</span>
          <div className="flex items-baseline gap-2 mt-1">
            <span className="font-mono text-xl font-bold text-fg-primary">8 Unidades</span>
            <span className="text-[11px] xl:text-xs font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full">
              100% Rastreados
            </span>
          </div>
        </div>
        <div className="rounded-4 border border-border bg-surface p-4 shadow-xs">
          <span className="text-xs xl:text-[13px] text-fg-muted font-medium">Em Rota de Entrega</span>
          <div className="flex items-baseline gap-2 mt-1">
            <span className="font-mono text-xl font-bold text-sky-600 dark:text-sky-400">5 Veículos</span>
            <span className="text-[11px] xl:text-xs font-semibold text-fg-muted">em trânsito</span>
          </div>
        </div>
        <div className="rounded-4 border border-border bg-surface p-4 shadow-xs">
          <span className="text-xs xl:text-[13px] text-fg-muted font-medium">Disponíveis no Pátio</span>
          <div className="flex items-baseline gap-2 mt-1">
            <span className="font-mono text-xl font-bold text-emerald-600 dark:text-emerald-400">2 Veículos</span>
            <span className="text-[11px] xl:text-xs font-semibold text-fg-muted">prontos</span>
          </div>
        </div>
        <div className="rounded-4 border border-border bg-surface p-4 shadow-xs">
          <span className="text-xs xl:text-[13px] text-fg-muted font-medium">Em Manutenção</span>
          <div className="flex items-baseline gap-2 mt-1">
            <span className="font-mono text-xl font-bold text-amber-600 dark:text-amber-400">1 Veículo</span>
            <span className="text-[11px] xl:text-xs font-semibold text-amber-600 bg-amber-500/10 px-2 py-0.5 rounded-full">
              Revisão
            </span>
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
              placeholder="Buscar por placa, modelo ou motorista..."
              className="pl-9 h-10 text-xs xl:text-[13px]"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
            <Button variant="outline" size="sm" className="gap-1.5 h-10 px-4 text-xs xl:text-[13px] text-fg-secondary cursor-pointer">
              <Filter size={14} />
              <span>Status</span>
            </Button>
            <Button variant="outline" size="sm" className="gap-1.5 h-10 px-4 text-xs xl:text-[13px] text-fg-secondary cursor-pointer">
              <Download size={14} />
              <span>Relatório</span>
            </Button>
          </div>
        </div>

        {/* Fleet Table */}
        <div className="overflow-x-auto rounded-3 border border-border">
          <table className="w-full text-left text-xs xl:text-[13px]">
            <thead className="bg-brand-50 border-b border-border text-fg-muted font-semibold uppercase tracking-wider text-[11px] xl:text-xs">
              <tr>
                <th className="px-4 py-3">Placa / Veículo</th>
                <th className="px-4 py-3 hidden sm:table-cell">Motorista</th>
                <th className="px-4 py-3 hidden md:table-cell">Odômetro</th>
                <th className="px-4 py-3 hidden lg:table-cell">Combustível</th>
                <th className="px-4 py-3 hidden xl:table-cell">Destino / Localização</th>
                <th className="px-4 py-3 text-center">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {filteredFleet.map((f) => (
                <tr key={f.id} className="hover:bg-brand-50/60 transition-colors">
                  <td className="px-4 py-2.5 font-medium text-fg-primary">
                    <div className="flex items-center gap-2">
                      <div className="flex h-7 w-7 items-center justify-center rounded-2 bg-sky-500/10 text-sky-600 shrink-0">
                        <Truck size={14} />
                      </div>
                      <div>
                        <span className="font-bold text-fg-primary block font-mono tracking-tight">{f.plate}</span>
                        <span className="text-[11px] xl:text-xs text-fg-muted">{f.vehicle}</span>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-2.5 font-bold text-fg-primary hidden sm:table-cell">{f.driver}</td>
                  <td className="px-4 py-2.5 text-fg-secondary font-mono hidden md:table-cell">{f.odometer}</td>
                  <td className="px-4 py-2.5 text-fg-secondary font-bold hidden lg:table-cell">{f.fuel}</td>
                  <td className="px-4 py-2.5 text-fg-muted hidden xl:table-cell">{f.route}</td>
                  <td className="px-4 py-2.5 text-center">
                    {f.status === 'Em Trânsito' ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/10 px-2.5 py-0.5 text-[11px] xl:text-xs font-bold text-sky-600 dark:text-sky-400">
                        <MapPin size={12} />
                        {f.status}
                      </span>
                    ) : f.status === 'Disponível' ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[11px] xl:text-xs font-bold text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 size={12} />
                        {f.status}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2.5 py-0.5 text-[11px] xl:text-xs font-bold text-amber-600 dark:text-amber-400">
                        <AlertTriangle size={12} />
                        {f.status}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
