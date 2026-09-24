import type { ContaPagar } from '@/db/schema/contas-pagar';
import type { ItemContaPagar } from '@/db/schema/itens-conta-pagar';

export type StatusContaPagar = 'ABERTO' | 'LIQUIDADO' | 'LIQUIDADO_PARCIAL' | 'CANCELADO';

// Status visual derivado (calculado no frontend/backend)
export type StatusVisualPagar = 'A_VENCER' | 'VENCIDO' | StatusContaPagar;

export interface ContaPagarRow extends ContaPagar {
  // Campos auxiliares calculados
  statusVisual?: StatusVisualPagar;
  // Resumo dos itens de compra (calculado na query)
  qtdItens?: number;
}

export interface ContaPagarKPIs {
  totalPagar: number;         // Soma do saldo devedor dos ABERTO / LIQUIDADO_PARCIAL
  totalPago: number;          // Soma dos pagamentos efetuados no período
  totalAVencer: number;       // Soma dos ABERTO com vencimento futuro no período
  totalVencido: number;       // Soma dos ABERTO com vencimento passado (em atraso)
  qtdTitulos: number;         // Total de títulos do período
  qtdVencidos: number;        // Qtd de títulos vencidos
  percentualLiquidado: number; // % liquidado no período
}

export interface ContasPagarResponse {
  success: boolean;
  data: ContaPagarRow[];
  kpis: ContaPagarKPIs;
  error?: string;
}

// ── Item de Compra (formulário) ──────────────────────────────────────────────
export interface ItemCompraFormData {
  id?: string;                // Temporário no frontend para controle de lista
  produtoId: string;
  produtoDescricao: string;
  produtoUnidade: string;
  quantidade: string;
  valorUnitario: string;
  valorTotalItem: string;     // calculado: qtd × valor unitário
}

export interface ContaPagarFormData {
  id?: string;
  documento?: string;
  parcela?: number;
  totalParcelas?: number;
  fornecedorId?: string | null;
  fornecedorNome?: string;
  formaPagamentoId?: string | null;
  formaPagamentoNome?: string;
  dataEmissao?: string;
  dataVencimento: string;
  valorOriginal: string | number;
  categoria?: string;
  centroCusto?: string;
  codigoBarras?: string;
  chavePix?: string;
  observacoes?: string;
  condicaoPagamento?: string; // Para geração de múltiplas parcelas (ex: "30/60/90")
  // Campos de compra com itens
  numeroNf?: string;
  serieNf?: string;
  itens?: ItemCompraFormData[];
  valorFrete?: string | number;
  valorOutrasDespesas?: string | number;
  // Opções de processamento
  darEntradaEstoque?: boolean;
  atualizarPrecoCusto?: boolean;
}

export interface ParcelaPreviewPagar {
  numero: number;
  total: number;
  documento: string;
  dias: number;
  dataVencimento: string;
  valor: number;
  isVencida?: boolean;
}

export interface LiquidacaoPagarFormData {
  dataLiquidacao: string;
  valorPago: string | number;
  valorJuros?: string | number;
  valorMulta?: string | number;
  valorDesconto?: string | number;
  observacoes?: string;
}

export interface FornecedorOption {
  id: string;
  codigo: number | null;
  nomeRazaoSocial: string;
  cpfCnpj: string | null;
}

export interface FormaPagamentoOption {
  id: string;
  codigo: number | null;
  nome: string;
  tipo: string | null;
}

export interface ProdutoOption {
  id: string;
  codigo: number | null;
  descricao: string;
  unidadeMedida: string;
  precoCusto: string | null;
  codigoEan: string | null;
  estoqueAtual: string | null;
}

export type ViewModePagar = 'list' | 'create' | 'edit';

// Re-exporta tipo do schema para conveniência
export type { ItemContaPagar };
