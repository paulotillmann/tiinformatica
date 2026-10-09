import type { Venda, VendaItem, VendaParcela } from '@/db/schema/vendas';
import type { FormaPagamento } from '@/db/schema/formas-pagamento';

export type TipoVenda = 'ORCAMENTO' | 'PRE_VENDA' | 'VENDA';
export type StatusVenda = 'RASCUNHO' | 'AGUARDANDO_APROVACAO' | 'APROVADA' | 'FATURADA' | 'CANCELADA';
export type FinalidadeCompra = 'USO_PROPRIO' | 'REVENDA';

export interface VendaKPIs {
  total: number;
  orcamentos: number;
  preVendas: number;
  vendas: number;
  valorPipeline: number; // Valor em negociação (não faturado/cancelado)
  valorFaturado: number;
  taxaConversao: number; // % de faturadas vs total
  vencidos: number; // Orçamentos com validade expirada
}

export interface VendasResponse {
  success: boolean;
  data: VendaRow[];
  kpis: VendaKPIs;
  error?: string;
}

export interface VendaRow extends Venda {
  formaPagamentoNome?: string | null;
  itensCount?: number;
}

export type VendaParcelaData = VendaParcela;

export interface VendaComItens extends Venda {
  itens: (VendaItem & { produtoCodigo?: number | null })[];
  formaPagamentoNome?: string | null;
  clienteCodigo?: number | null;
  clienteRazaoSocial?: string | null;
  clienteNomeFantasia?: string | null;
  clienteCpfCnpj?: string | null;
  clienteRgIe?: string | null;
  clienteCep?: string | null;
  clienteEndereco?: string | null;
  clienteNumero?: string | null;
  clienteComplemento?: string | null;
  clienteBairro?: string | null;
  clienteCidade?: string | null;
  clienteEstado?: string | null;
  clienteTelefone?: string | null;
  clienteCelular?: string | null;
  clienteEmail?: string | null;
}

export interface VendaItemFormData {
  produtoId: string;
  produtoDescricao: string;
  produtoUnidade: string;
  quantidade: string | number;
  precoUnitario: string | number;
  descontoItemPercentual?: string | number;
  descontoItemValor?: string | number;
  valorTotalItem?: string | number;
  observacoes?: string;
}

export interface VendaFormData {
  id?: string;
  tipo: TipoVenda;
  status?: StatusVenda;
  clienteId?: string;
  clienteNome?: string;
  vendedorId?: string;
  vendedorNome?: string;
  dataEmissao?: string;
  dataValidade?: string;
  formaPagamentoId?: string;
  condicaoPagamento?: string;
  parcelas?: VendaParcelaData[];
  descontoPercentual?: string | number;
  descontoValor?: string | number;
  acrescimo?: string | number;
  valorFrete?: string | number;
  /** Define o consumidor final da NF-e; vazio = não informada. */
  finalidadeCompra?: FinalidadeCompra | null;
  observacoes?: string;
  itens: VendaItemFormData[];
}

export interface ClienteOption {
  id: string;
  codigo: number | null;
  nomeRazaoSocial: string;
  cpfCnpj: string | null;
}

export interface ProdutoOption {
  id: string;
  codigo: number | null;
  descricao: string;
  precoVenda: string | null;
  estoqueAtual: string | null;
  unidadeMedida: string;
}

export type ViewMode = 'list' | 'create' | 'edit';

export interface ItemLicencaPendente {
  vendaItemId: string;
  produtoId: string;
  produtoCodigo?: number | null;
  produtoDescricao: string;
  quantidade: number;
  prazoLicencaValor: number;
  prazoLicencaUnidade: 'DIAS' | 'MESES';
  dataInicio: string; // YYYY-MM-DD
  dataVencimento: string; // YYYY-MM-DD
  observacoes?: string;
}

export interface LicencasPendentesVendaData {
  vendaId: string;
  vendaNumero: number;
  clienteId?: string | null;
  clienteNome?: string | null;
  itens: ItemLicencaPendente[];
}

