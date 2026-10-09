'use client';

import * as React from 'react';
import { ShieldCheck } from 'lucide-react';
import { PageHeader } from '@/components/layout/page-header';
import { ContratoLicencaTable } from '@/components/contratos-licenca/contrato-licenca-table';
import { ContratoLicencaModal } from '@/components/contratos-licenca/contrato-licenca-modal';
import {
  getContratosLicencaAction,
  updateStatusContratoLicencaAction,
} from '@/app/actions/contratos-licenca';
import { toast } from '@/lib/toast';
import type {
  ContratoLicencaRow,
  ContratoLicencaStatus,
} from '@/components/contratos-licenca/types';

export default function ContratosLicencaPage() {
  const [contratos, setContratos] = React.useState<ContratoLicencaRow[]>([]);
  const [isLoading, setIsLoading] = React.useState(true);
  const [isRefreshing, setIsRefreshing] = React.useState(false);

  // Edit Modal State
  const [modalOpen, setModalOpen] = React.useState(false);
  const [selectedContrato, setSelectedContrato] = React.useState<ContratoLicencaRow | null>(null);

  // Load Contratos
  const loadContratos = React.useCallback(async (showRefreshing = false) => {
    if (showRefreshing) setIsRefreshing(true);
    else setIsLoading(true);

    try {
      const res = await getContratosLicencaAction();
      if (res.success) {
        setContratos(res.data);
      } else {
        toast.error(res.error || 'Falha ao consultar contratos de licença.');
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Erro inesperado.');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  React.useEffect(() => {
    loadContratos();
  }, [loadContratos]);

  const handleOpenEdit = (contrato: ContratoLicencaRow) => {
    setSelectedContrato(contrato);
    setModalOpen(true);
  };

  const handleChangeStatus = async (id: string, status: ContratoLicencaStatus) => {
    try {
      const res = await updateStatusContratoLicencaAction(id, status);
      if (res.success) {
        const labels: Record<ContratoLicencaStatus, string> = {
          ATIVO: 'Contrato reativado com sucesso.',
          RENOVADO: 'Contrato marcado como renovado.',
          CANCELADO: 'Contrato cancelado com sucesso.',
        };
        toast.success(labels[status]);
        await loadContratos(true);
      } else {
        toast.error(res.error || 'Erro ao alterar status do contrato.');
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Erro inesperado.');
    }
  };

  return (
    <div className="space-y-4 sm:space-y-4.5 animate-in fade-in duration-300">
      {/* Page Header */}
      <PageHeader
        title="Contratos de Licenças"
        subtitle="Gestão e acompanhamento de vencimentos de licenças e softwares"
        icon={ShieldCheck}
        badge="Licenças"
        badgeVariant="accent"
        breadcrumbs={[
          { label: 'Início', href: '/dashboard' },
          { label: 'Comercial' },
          { label: 'Contratos de Licenças' },
        ]}
      />

      {/* Main Grid Content */}
      <div className="rounded-4 border border-border bg-surface p-4 xl:p-5 shadow-xs min-h-[500px]">
        <ContratoLicencaTable
          contratos={contratos}
          isLoading={isLoading}
          isRefreshing={isRefreshing}
          onRefresh={() => loadContratos(true)}
          onEditContrato={handleOpenEdit}
          onChangeStatus={handleChangeStatus}
        />
      </div>

      {/* Edit Modal */}
      <ContratoLicencaModal
        isOpen={modalOpen}
        contrato={selectedContrato}
        onClose={() => {
          setModalOpen(false);
          setSelectedContrato(null);
        }}
        onSuccess={() => loadContratos(true)}
      />
    </div>
  );
}
