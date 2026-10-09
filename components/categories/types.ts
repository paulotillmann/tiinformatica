import type { CategoriaProduto } from '@/db/schema/produtos';

export interface CategoriaKPIs {
  total: number;
  ativas: number;
  inativas: number;
  comLicenca: number;
}

export type PrazoLicencaUnidade = 'DIAS' | 'MESES';

export interface PrazoLicencaOpcao {
  label: string;
  valor: number | null;
  unidade: PrazoLicencaUnidade | null;
}

export const OPCOES_PRAZO_LICENCA: PrazoLicencaOpcao[] = [
  { label: 'Sem prazo de licença (Produto físico / outros)', valor: null, unidade: null },
  { label: '2 dias', valor: 2, unidade: 'DIAS' },
  { label: '12 meses', valor: 12, unidade: 'MESES' },
  { label: '24 meses', valor: 24, unidade: 'MESES' },
  { label: '36 meses', valor: 36, unidade: 'MESES' },
  { label: '48 meses', valor: 48, unidade: 'MESES' },
];

export interface CategoriaFormData {
  id?: string;
  nome: string;
  descricao?: string;
  prazoLicencaValor?: number | null;
  prazoLicencaUnidade?: PrazoLicencaUnidade | null;
  ativo?: boolean;
}

export type ViewMode = 'list' | 'create' | 'edit';
