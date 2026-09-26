'use client';

import * as React from 'react';
import {
  Save,
  X,
  Building2,
  CreditCard,
  Calendar,
  DollarSign,
  FileText,
  Tag,
  Layers,
  Clock,
  Check,
  AlertCircle,
  Barcode,
  QrCode,
} from 'lucide-react';
import {
  maskCurrency,
  parseCurrencyInput,
  formatNumberPtBr,
  formatCurrencyBRL,
  parseCondicaoPagamento,
} from '@/lib/utils/masks-and-validators';
import type {
  ContaPagarFormData,
  FornecedorOption,
  FormaPagamentoOption,
  ProdutoOption,
  ParcelaPreviewPagar,
  ItemCompraFormData,
} from '@/components/contas-pagar/types';
import type { ContaPagar } from '@/db/schema/contas-pagar';
import { ItensCompraSection } from '@/components/contas-pagar/itens-compra-section';

interface ContaPagarFormProps {
  initialData?: ContaPagar | null;
  onSave: (formData: ContaPagarFormData) => Promise<{ success: boolean; error?: string }>;
  onCancel: () => void;
}

const ATALHOS_PARCELAMENTO = [
  { label: 'À Vista', value: '0' },
  { label: '30 dias', value: '30' },
  { label: '15/45', value: '15/45' },
  { label: '30/60', value: '30/60' },
  { label: '30/60/90', value: '30/60/90' },
  { label: '30/60/90/120', value: '30/60/90/120' },
  { label: '0/30/60', value: '0/30/60' },
];

const CATEGORIAS_PAGAR = [
  'Fornecedor / Peças',
  'Aluguel',
  'Combustível',
  'Energia',
  'Internet',
  'Comissão',
  'Impostos & Tributos',
  'Serviços Terceirizados',
  'Folha / Pessoal',
  'Outros',
];

const CENTROS_CUSTO = [
  'Geral',
  'Loja / Vendas',
  'Oficina / Assistência',
  'Administrativo',
  'TI / Infra',
];

export function ContaPagarForm({
  initialData,
  onSave,
  onCancel,
}: ContaPagarFormProps) {
  const isEdit = !!initialData;
  const todayStr = new Date().toISOString().split('T')[0];

  // Form state
  const [documento, setDocumento] = React.useState(initialData?.documento || '');
  const [fornecedorId, setFornecedorId] = React.useState(initialData?.fornecedorId || '');
  const [fornecedorNome, setFornecedorNome] = React.useState(initialData?.fornecedorNome || '');
  const [formaPagamentoId, setFormaPagamentoId] = React.useState(initialData?.formaPagamentoId || '');
  const [formaPagamentoNome, setFormaPagamentoNome] = React.useState(initialData?.formaPagamentoNome || '');
  const [dataEmissao, setDataEmissao] = React.useState(
    initialData?.dataEmissao
      ? new Date(initialData.dataEmissao).toISOString().split('T')[0]
      : todayStr,
  );
  const [dataVencimento, setDataVencimento] = React.useState(
    initialData?.dataVencimento || todayStr,
  );
  const [valorOriginal, setValorOriginal] = React.useState(
    initialData?.valorOriginal ? formatNumberPtBr(initialData.valorOriginal) : '',
  );
  const [condicaoPagamento, setCondicaoPagamento] = React.useState('');
  const [categoria, setCategoria] = React.useState(initialData?.categoria || 'Fornecedor / Peças');
  const [centroCusto, setCentroCusto] = React.useState(initialData?.centroCusto || 'Geral');
  const [codigoBarras, setCodigoBarras] = React.useState(initialData?.codigoBarras || '');
  const [chavePix, setChavePix] = React.useState(initialData?.chavePix || '');
  const [observacoes, setObservacoes] = React.useState(initialData?.observacoes || '');

  // Itens de compra (apenas quando categoria = Fornecedor / Peças)
  const [itensCompra, setItensCompra] = React.useState<ItemCompraFormData[]>([]);
  const [valorFrete, setValorFrete] = React.useState('');
  const [valorOutrasDespesas, setValorOutrasDespesas] = React.useState('');
  const [darEntradaEstoque, setDarEntradaEstoque] = React.useState(true);
  const [atualizarPrecoCusto, setAtualizarPrecoCusto] = React.useState(true);
  const [numeroNf, setNumeroNf] = React.useState(initialData?.numeroNf || '');
  const [serieNf, setSerieNf] = React.useState(initialData?.serieNf || '1');

  // Options
  const [fornecedoresOptions, setFornecedoresOptions] = React.useState<FornecedorOption[]>([]);
  const [formasPgtoOptions, setFormasPgtoOptions] = React.useState<FormaPagamentoOption[]>([]);
  const [produtosOptions, setProdutosOptions] = React.useState<ProdutoOption[]>([]);
  const [isLoadingOptions, setIsLoadingOptions] = React.useState(true);
  const [isLoadingProdutos, setIsLoadingProdutos] = React.useState(false);

  // Submission
  const [isSaving, setIsSaving] = React.useState(false);
  const [error, setError] = React.useState('');

  // Determina se deve exibir seção de itens
  const showItensSection = !isEdit && categoria === 'Fornecedor / Peças';

  // Quando itens mudam → atualizar valor original automaticamente
  React.useEffect(() => {
    if (!showItensSection || itensCompra.length === 0) return;

    const subtotal = itensCompra.reduce((acc, item) => {
      return acc + parseCurrencyInput(item.valorTotalItem);
    }, 0);
    const frete = parseCurrencyInput(valorFrete);
    const despesas = parseCurrencyInput(valorOutrasDespesas);
    const total = subtotal + frete + despesas;

    if (total > 0) {
      setValorOriginal(
        total.toLocaleString('pt-BR', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }),
      );
    }
  }, [itensCompra, valorFrete, valorOutrasDespesas, showItensSection]);

  // Status calculado do vencimento (Vencido, Vence hoje, A vencer)
  const vencimentoStatus = React.useMemo(() => {
    if (!dataVencimento) return null;
    const [y, m, d] = dataVencimento.split('-').map(Number);
    if (!y || !m || !d) return null;
    const vencDate = new Date(y, m - 1, d);
    const [ty, tm, td] = todayStr.split('-').map(Number);
    const todayDate = new Date(ty, tm - 1, td);

    const diffTime = vencDate.getTime() - todayDate.getTime();
    const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24));

    if (diffDays < 0) {
      const diasAtraso = Math.abs(diffDays);
      return {
        tipo: 'vencido' as const,
        dias: diasAtraso,
        label: `Vencido há ${diasAtraso} dia${diasAtraso > 1 ? 's' : ''}`,
        badgeClass: 'text-rose-600 bg-rose-500/10 border-rose-500/30',
      };
    } else if (diffDays === 0) {
      return {
        tipo: 'hoje' as const,
        dias: 0,
        label: 'Vence hoje',
        badgeClass: 'text-amber-600 bg-amber-500/10 border-amber-500/30',
      };
    } else {
      return {
        tipo: 'a_vencer' as const,
        dias: diffDays,
        label: `A vencer em ${diffDays} dia${diffDays > 1 ? 's' : ''}`,
        badgeClass: 'text-sky-600 bg-sky-500/10 border-sky-500/30',
      };
    }
  }, [dataVencimento, todayStr]);

  // Load options
  React.useEffect(() => {
    const loadOptions = async () => {
      setIsLoadingOptions(true);
      setIsLoadingProdutos(true);
      try {
        const [fornRes, fpRes, prodRes] = await Promise.all([
          import('@/app/actions/contas-pagar').then((m) => m.getFornecedoresForContasAction()),
          import('@/app/actions/contas-pagar').then((m) => m.getFormasPagamentoForContasAction()),
          import('@/app/actions/contas-pagar').then((m) => m.getProdutosForCompraAction()),
        ]);

        if (fornRes.success) setFornecedoresOptions(fornRes.data);
        if (fpRes.success) setFormasPgtoOptions(fpRes.data);
        if (prodRes.success) setProdutosOptions(prodRes.data);
      } catch {
        // Silently fail; options will be empty
      } finally {
        setIsLoadingOptions(false);
        setIsLoadingProdutos(false);
      }
    };
    loadOptions();
  }, []);

  // Quando muda o fornecedor selecionado
  const handleFornecedorChange = (id: string) => {
    setFornecedorId(id);
    if (!id) {
      // Deixa o nome editável livremente se for avulso
      return;
    }
    const found = fornecedoresOptions.find((f) => f.id === id);
    if (found) {
      setFornecedorNome(found.nomeRazaoSocial);
    }
  };

  // Quando muda a forma de pagamento selecionada
  const handleFormaPgtoChange = (id: string) => {
    setFormaPagamentoId(id);
    const found = formasPgtoOptions.find((f) => f.id === id);
    setFormaPagamentoNome(found?.nome || '');
  };

  // Calcular parcelas em tempo real para pré-visualização
  const parcelasCalculadas = React.useMemo<ParcelaPreviewPagar[]>(() => {
    if (isEdit || !condicaoPagamento.trim()) return [];

    const diasList = parseCondicaoPagamento(condicaoPagamento);
    if (!diasList || diasList.length === 0) return [];

    const valTotal = parseCurrencyInput(valorOriginal);
    const total = diasList.length;
    const valBase = total > 0 ? parseFloat((valTotal / total).toFixed(2)) : 0;
    const valUltima = total > 0 ? parseFloat((valTotal - (valBase * (total - 1))).toFixed(2)) : 0;

    const baseDate = dataEmissao ? new Date(dataEmissao + 'T12:00:00') : new Date();
    const docBase = documento.trim() || 'PAG-NOVO';

    return diasList.map((dias, idx) => {
      const numParcela = idx + 1;
      const isUltima = numParcela === total;
      const vDate = new Date(baseDate);
      vDate.setDate(vDate.getDate() + dias);
      const isVencida = vDate.toISOString().split('T')[0] < todayStr;

      return {
        numero: numParcela,
        total,
        documento: total > 1 ? `${docBase}/${String(numParcela).padStart(2, '0')}` : docBase,
        dias,
        dataVencimento: vDate.toLocaleDateString('pt-BR'),
        valor: isUltima && total > 1 ? valUltima : valBase,
        isVencida,
      };
    });
  }, [isEdit, condicaoPagamento, valorOriginal, dataEmissao, documento, todayStr]);

  // Altera condição de parcelamento e sincroniza vencimento se for parcela única
  const handleCondicaoChange = (novaCondicao: string) => {
    setCondicaoPagamento(novaCondicao);
    if (novaCondicao.trim()) {
      const diasList = parseCondicaoPagamento(novaCondicao);
      if (diasList && diasList.length === 1) {
        const baseDate = dataEmissao ? new Date(dataEmissao + 'T12:00:00') : new Date();
        baseDate.setDate(baseDate.getDate() + diasList[0]);
        setDataVencimento(baseDate.toISOString().split('T')[0]);
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const val = parseCurrencyInput(valorOriginal);
    if (!val || val <= 0) {
      setError('O valor original deve ser maior que zero.');
      return;
    }

    if (!dataVencimento && parcelasCalculadas.length === 0) {
      setError('Data de vencimento é obrigatória.');
      return;
    }

    // Validar itens se tiver itens
    if (showItensSection && itensCompra.length > 0) {
      const itensInvalidos = itensCompra.filter(
        (item) => !item.produtoId || parseCurrencyInput(item.quantidade) <= 0,
      );
      if (itensInvalidos.length > 0) {
        setError('Existem itens de compra sem produto ou com quantidade inválida.');
        return;
      }
    }

    setIsSaving(true);

    try {
      const result = await onSave({
        id: initialData?.id,
        documento: documento.trim() || undefined,
        fornecedorId: fornecedorId || undefined,
        fornecedorNome: fornecedorNome.trim() || undefined,
        formaPagamentoId: formaPagamentoId || undefined,
        formaPagamentoNome: formaPagamentoNome || undefined,
        dataEmissao,
        dataVencimento,
        valorOriginal: val.toFixed(2),
        categoria: categoria || 'Outros',
        centroCusto: centroCusto || 'Geral',
        codigoBarras: codigoBarras.trim() || undefined,
        chavePix: chavePix.trim() || undefined,
        observacoes: observacoes.trim() || undefined,
        condicaoPagamento: !isEdit && condicaoPagamento.trim() ? condicaoPagamento.trim() : undefined,
        // Campos de itens de compra
        numeroNf: numeroNf.trim() || undefined,
        serieNf: serieNf.trim() || undefined,
        itens: showItensSection && itensCompra.length > 0 ? itensCompra : undefined,
        valorFrete: valorFrete || undefined,
        valorOutrasDespesas: valorOutrasDespesas || undefined,
        darEntradaEstoque: showItensSection && itensCompra.length > 0 ? darEntradaEstoque : undefined,
        atualizarPrecoCusto: showItensSection && itensCompra.length > 0 ? atualizarPrecoCusto : undefined,
      });

      if (!result.success) {
        setError(result.error || 'Erro ao salvar título a pagar.');
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erro inesperado ao salvar.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3.5 pb-4 border-b border-border/60">
        <div className="flex h-10 w-10 items-center justify-center rounded-3 bg-amber-500/10">
          <FileText size={20} className="text-amber-600" />
        </div>
        <div>
          <h3 className="font-display text-sm lg:text-base font-bold text-fg-primary">
            {isEdit ? 'Editar Título a Pagar' : 'Novo Título a Pagar'}
          </h3>
          <p className="text-xs lg:text-sm text-fg-muted">
            {isEdit
              ? `Editando documento ${initialData?.documento}`
              : 'Cadastre faturas de compras, despesas fixas, tributos ou gere parcelamentos'}
          </p>
        </div>
      </div>

      {/* Error */}
      {error && (
        <div className="rounded-3 border border-rose-500/30 bg-rose-500/10 p-3.5">
          <p className="text-xs lg:text-sm font-medium text-rose-600">{error}</p>
        </div>
      )}

      {/* Seção 1: Identificação e Favorecido */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4.5">
        {/* Documento / Fatura */}
        <div>
          <label className="text-xs lg:text-sm font-semibold text-fg-secondary mb-1.5 block">
            <FileText size={14} className="inline mr-1" />
            Nº Documento / Fatura / NF-e
          </label>
          <input
            type="text"
            value={documento}
            onChange={(e) => setDocumento(e.target.value)}
            placeholder="Automático (ex: NF-048912, DAS-08/26)"
            className="h-10 lg:h-10.5 w-full rounded-3 border border-border bg-surface px-3.5 text-xs lg:text-sm text-fg-primary placeholder:text-fg-muted focus:border-accent-9 focus:ring-1 focus:ring-accent-9 uppercase font-mono"
          />
        </div>

        {/* Categoria */}
        <div>
          <label className="text-xs lg:text-sm font-semibold text-fg-secondary mb-1.5 block">
            <Tag size={14} className="inline mr-1" />
            Categoria da Despesa
          </label>
          <select
            value={categoria}
            onChange={(e) => setCategoria(e.target.value)}
            className="h-10 lg:h-10.5 w-full rounded-3 border border-border bg-surface px-3.5 text-xs lg:text-sm text-fg-primary focus:border-accent-9 font-medium"
          >
            {CATEGORIAS_PAGAR.map((cat) => (
              <option key={cat} value={cat}>{cat}</option>
            ))}
          </select>
        </div>

        {/* Seleção de Fornecedor Cadastrado */}
        <div>
          <label className="text-xs lg:text-sm font-semibold text-fg-secondary mb-1.5 block">
            <Building2 size={14} className="inline mr-1" />
            Fornecedor Cadastrado (Opcional)
          </label>
          <select
            value={fornecedorId}
            onChange={(e) => handleFornecedorChange(e.target.value)}
            className="h-10 lg:h-10.5 w-full rounded-3 border border-border bg-surface px-3.5 text-xs lg:text-sm text-fg-primary focus:border-accent-9"
            disabled={isLoadingOptions}
          >
            <option value="">-- Selecione ou informe favorecido avulso ao lado --</option>
            {fornecedoresOptions.map((f) => (
              <option key={f.id} value={f.id}>
                {f.nomeRazaoSocial} {f.cpfCnpj ? `(${f.cpfCnpj})` : ''}
              </option>
            ))}
          </select>
        </div>

        {/* Favorecido / Nome Avulso */}
        <div>
          <label className="text-xs lg:text-sm font-semibold text-fg-secondary mb-1.5 block">
            Favorecido / Beneficiário da Conta
          </label>
          <input
            type="text"
            value={fornecedorNome}
            onChange={(e) => setFornecedorNome(e.target.value)}
            placeholder="Ex: Aldo Eletrônicos, CEMIG, Receita Federal..."
            className="h-10 lg:h-10.5 w-full rounded-3 border border-border bg-surface px-3.5 text-xs lg:text-sm text-fg-primary placeholder:text-fg-muted focus:border-accent-9 focus:ring-1 focus:ring-accent-9 uppercase"
          />
        </div>

        {/* Centro de Custo */}
        <div>
          <label className="text-xs lg:text-sm font-semibold text-fg-secondary mb-1.5 block">
            <Layers size={14} className="inline mr-1" />
            Centro de Custo
          </label>
          <select
            value={centroCusto}
            onChange={(e) => setCentroCusto(e.target.value)}
            className="h-10 lg:h-10.5 w-full rounded-3 border border-border bg-surface px-3.5 text-xs lg:text-sm text-fg-primary focus:border-accent-9"
          >
            {CENTROS_CUSTO.map((cc) => (
              <option key={cc} value={cc}>{cc}</option>
            ))}
          </select>
        </div>

        {/* Forma de Pagamento */}
        <div>
          <label className="text-xs lg:text-sm font-semibold text-fg-secondary mb-1.5 block">
            <CreditCard size={14} className="inline mr-1" />
            Forma de Pagamento
          </label>
          <select
            value={formaPagamentoId}
            onChange={(e) => handleFormaPgtoChange(e.target.value)}
            className="h-10 lg:h-10.5 w-full rounded-3 border border-border bg-surface px-3.5 text-xs lg:text-sm text-fg-primary focus:border-accent-9"
            disabled={isLoadingOptions}
          >
            <option value="">-- Selecione uma forma de pagamento --</option>
            {formasPgtoOptions.map((f) => (
              <option key={f.id} value={f.id}>
                {f.nome} {f.tipo ? `(${f.tipo})` : ''}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Seção Itens de Compra (condicional: categoria = Fornecedor / Peças) */}
      {showItensSection && (
        <ItensCompraSection
          itens={itensCompra}
          onItensChange={setItensCompra}
          produtos={produtosOptions}
          isLoadingProdutos={isLoadingProdutos}
          valorFrete={valorFrete}
          onValorFreteChange={setValorFrete}
          valorOutrasDespesas={valorOutrasDespesas}
          onValorOutrasDespesasChange={setValorOutrasDespesas}
          darEntradaEstoque={darEntradaEstoque}
          onDarEntradaEstoqueChange={setDarEntradaEstoque}
          atualizarPrecoCusto={atualizarPrecoCusto}
          onAtualizarPrecoCustoChange={setAtualizarPrecoCusto}
          numeroNf={numeroNf}
          onNumeroNfChange={setNumeroNf}
          serieNf={serieNf}
          onSerieNfChange={setSerieNf}
        />
      )}

      {/* Seção 2: Datas e Valores */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4.5 pt-3 border-t border-border/40">
        {/* Data Emissão */}
        <div>
          <label className="text-xs lg:text-sm font-semibold text-fg-secondary mb-1.5 block">
            <Calendar size={14} className="inline mr-1" />
            Data de Emissão
          </label>
          <input
            type="date"
            value={dataEmissao}
            onChange={(e) => setDataEmissao(e.target.value)}
            className="h-10 lg:h-10.5 w-full rounded-3 border border-border bg-surface px-3.5 text-xs lg:text-sm text-fg-primary focus:border-accent-9"
            required
          />
        </div>

        {/* Data Vencimento */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="text-xs lg:text-sm font-semibold text-fg-secondary">
              <Clock size={14} className="inline mr-1" />
              Data de Vencimento *
            </label>
            {vencimentoStatus && (
              <span className={`text-xs font-semibold px-2 py-0.5 rounded border ${vencimentoStatus.badgeClass}`}>
                {vencimentoStatus.label}
              </span>
            )}
          </div>
          <input
            type="date"
            value={dataVencimento}
            onChange={(e) => setDataVencimento(e.target.value)}
            className="h-10 lg:h-10.5 w-full rounded-3 border border-border bg-surface px-3.5 text-xs lg:text-sm text-fg-primary focus:border-accent-9"
            required={parcelasCalculadas.length === 0}
          />
        </div>

        {/* Valor Original */}
        <div>
          <label className="text-xs lg:text-sm font-semibold text-fg-secondary mb-1.5 block">
            <DollarSign size={14} className="inline mr-1" />
            Valor Original (R$) *
            {showItensSection && itensCompra.length > 0 && (
              <span className="text-xs text-amber-600 ml-1">(calculado dos itens, editável)</span>
            )}
          </label>
          <div className="relative">
            <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs lg:text-sm font-bold text-fg-muted">
              R$
            </span>
            <input
              type="text"
              value={valorOriginal}
              onChange={(e) => setValorOriginal(maskCurrency(e.target.value))}
              placeholder="0,00"
              className="h-10 lg:h-10.5 w-full rounded-3 border border-border bg-surface pl-10 pr-3.5 text-xs lg:text-sm font-mono font-bold text-fg-primary focus:border-accent-9"
              required
            />
          </div>
        </div>
      </div>

      {/* Seção 3: Dados Bancários e Pagamento Rápido */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4.5 pt-3 border-t border-border/40">
        {/* Código de Barras / Linha Digitável */}
        <div>
          <label className="text-xs lg:text-sm font-semibold text-fg-secondary mb-1.5 block">
            <Barcode size={14} className="inline mr-1" />
            Linha Digitável / Código de Barras do Boleto
          </label>
          <input
            type="text"
            value={codigoBarras}
            onChange={(e) => setCodigoBarras(e.target.value)}
            placeholder="Cole aqui os números do boleto/guia (47 ou 48 dígitos)"
            className="h-10 lg:h-10.5 w-full rounded-3 border border-border bg-surface px-3.5 text-xs lg:text-sm font-mono text-fg-primary placeholder:text-fg-muted focus:border-accent-9"
          />
        </div>

        {/* Chave PIX */}
        <div>
          <label className="text-xs lg:text-sm font-semibold text-fg-secondary mb-1.5 block">
            <QrCode size={14} className="inline mr-1" />
            Chave PIX do Favorecido
          </label>
          <input
            type="text"
            value={chavePix}
            onChange={(e) => setChavePix(e.target.value)}
            placeholder="CNPJ, E-mail, Celular ou Chave Aleatória"
            className="h-10 lg:h-10.5 w-full rounded-3 border border-border bg-surface px-3.5 text-xs lg:text-sm font-mono text-fg-primary placeholder:text-fg-muted focus:border-accent-9"
          />
        </div>
      </div>

      {/* Seção 4: Gerador de Parcelas (apenas no modo criação) */}
      {!isEdit && (
        <div className="rounded-4 border border-border/80 bg-brand-50/50 p-4.5 space-y-3.5">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-xs lg:text-sm font-bold text-fg-primary block">
                Condição de Pagamento / Parcelamento
              </span>
              <span className="text-xs text-fg-muted">
                Informe prazos em dias separados por barra (ex: &quot;30/60/90&quot;) para desdobrar automaticamente
              </span>
            </div>
            {parcelasCalculadas.length > 1 && (
              <span className="text-xs font-semibold text-amber-600 bg-amber-500/10 px-2.5 py-0.5 rounded-full">
                {parcelasCalculadas.length} parcelas
              </span>
            )}
          </div>

          {/* Atalhos Rápidos */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-fg-muted mr-1">Atalhos:</span>
            {ATALHOS_PARCELAMENTO.map((atalho) => (
              <button
                key={atalho.value}
                type="button"
                onClick={() => handleCondicaoChange(atalho.value)}
                className={`text-xs px-3 py-1.5 rounded-3 border transition-colors cursor-pointer ${
                  condicaoPagamento === atalho.value
                    ? 'border-amber-500 bg-amber-500/10 text-amber-700 dark:text-amber-300 font-bold'
                    : 'border-border bg-surface text-fg-secondary hover:bg-brand-100'
                }`}
              >
                {atalho.label}
              </button>
            ))}
            {condicaoPagamento && (
              <button
                type="button"
                onClick={() => handleCondicaoChange('')}
                className="text-xs px-2.5 py-1 text-fg-muted hover:text-rose-600 transition-colors cursor-pointer"
              >
                Limpar
              </button>
            )}
          </div>

          {/* Input de condição livre */}
          <div className="max-w-xs">
            <input
              type="text"
              value={condicaoPagamento}
              onChange={(e) => handleCondicaoChange(e.target.value)}
              placeholder="Customizado: 10/20/30/40"
              className="h-9.5 w-full rounded-3 border border-border bg-surface px-3 text-xs lg:text-sm text-fg-primary font-mono placeholder:text-fg-muted focus:border-accent-9"
            />
          </div>

          {/* Tabela de Pré-visualização das Parcelas */}
          {parcelasCalculadas.length > 1 && (
            <div className="rounded-3 border border-border bg-surface overflow-hidden mt-3">
              <table className="w-full text-left">
                <thead className="bg-brand-100/70 border-b border-border text-fg-muted font-bold text-xs uppercase">
                  <tr>
                    <th className="py-2.5 px-3.5">Parcela</th>
                    <th className="py-2.5 px-3.5">Documento Gerado</th>
                    <th className="py-2.5 px-3.5">Prazo</th>
                    <th className="py-2.5 px-3.5">Data Vencimento</th>
                    <th className="py-2.5 px-3.5 text-right">Valor da Parcela</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60 text-xs lg:text-sm">
                  {parcelasCalculadas.map((p) => (
                    <tr key={p.numero} className="hover:bg-brand-50/50">
                      <td className="py-2.5 px-3.5 font-semibold text-fg-primary">
                        {p.numero}/{p.total}
                      </td>
                      <td className="py-2.5 px-3.5 font-mono text-xs text-fg-secondary">
                        {p.documento}
                      </td>
                      <td className="py-2.5 px-3.5 text-fg-muted">
                        {p.dias === 0 ? 'À vista' : `${p.dias} dias`}
                      </td>
                      <td className="py-2.5 px-3.5">
                        <span className={p.isVencida ? 'text-rose-600 font-bold' : 'text-fg-primary'}>
                          {p.dataVencimento}
                        </span>
                      </td>
                      <td className="py-2.5 px-3.5 text-right font-mono font-bold text-fg-primary">
                        {formatCurrencyBRL(p.valor)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Seção 5: Observações */}
      <div>
        <label className="text-xs lg:text-sm font-semibold text-fg-secondary mb-1.5 block">
          Observações / Histórico
        </label>
        <textarea
          value={observacoes}
          onChange={(e) => setObservacoes(e.target.value)}
          placeholder="Anotações internas sobre a despesa, acordo com fornecedor, etc..."
          rows={3}
          className="w-full rounded-3 border border-border bg-surface p-3.5 text-xs lg:text-sm text-fg-primary placeholder:text-fg-muted focus:border-accent-9 resize-none"
        />
      </div>

      {/* Bottom Actions Bar */}
      <div className="flex items-center justify-end gap-3 pt-4 border-t border-border/60">
        <button
          type="button"
          onClick={onCancel}
          disabled={isSaving}
          className="h-10.5 rounded-3 border border-border bg-surface px-5 text-xs lg:text-sm font-semibold text-fg-secondary hover:bg-brand-100 transition-colors cursor-pointer"
        >
          Cancelar / Voltar à Lista
        </button>

        <button
          type="submit"
          disabled={isSaving}
          className="relative group inline-flex items-center gap-2 h-10.5 rounded-3 bg-gradient-to-r from-[#0a0f1d] via-[#111827] to-[#0a0f1d] px-6 text-xs lg:text-sm font-bold text-white border border-slate-800 shadow-md shadow-slate-950/20 hover:border-sky-500/50 hover:shadow-[0_0_20px_rgba(0,229,255,0.2)] active:scale-[0.99] transition-all cursor-pointer disabled:opacity-50"
        >
          {isSaving ? (
            <div className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full" />
          ) : (
            <Save size={16} />
          )}
          <span>
            {isSaving
              ? 'Salvando...'
              : isEdit
              ? 'Salvar Alterações'
              : parcelasCalculadas.length > 1
              ? `Gerar ${parcelasCalculadas.length} Parcelas`
              : showItensSection && itensCompra.length > 0
              ? `Salvar Compra (${itensCompra.length} ${itensCompra.length === 1 ? 'item' : 'itens'})`
              : 'Salvar Título a Pagar'}
          </span>
        </button>
      </div>
    </form>
  );
}
