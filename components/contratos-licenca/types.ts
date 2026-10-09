export type ContratoLicencaStatus = 'ATIVO' | 'RENOVADO' | 'CANCELADO';

export interface ContratoLicencaRow {
  id: string;
  codigo: number;
  vendaId: string | null;
  vendaNumero: number | null;
  vendaItemId: string | null;
  clienteId: string | null;
  clienteNome: string | null;
  produtoId: string;
  produtoCodigo?: number | null;
  produtoDescricao: string;
  quantidade: string | number;
  prazoLicencaValor: number | null;
  prazoLicencaUnidade: 'DIAS' | 'MESES' | null;
  dataInicio: string; // YYYY-MM-DD
  dataVencimento: string; // YYYY-MM-DD
  status: ContratoLicencaStatus;
  observacoes: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface ContratoLicencaFormData {
  dataInicio: string;
  dataVencimento: string;
  status: ContratoLicencaStatus;
  observacoes?: string | null;
}
