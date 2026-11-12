'use client';

import * as React from 'react';
import {
  Plus,
  Trash2,
  Search,
  CheckCircle2,
  Package,
  ShoppingCart,
  Calculator,
  FileText,
  CalendarDays,
  RotateCcw,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  parseCondicaoPagamento,
  maskCurrency,
  maskDecimal,
  parseCurrencyInput,
  formatNumberPtBr,
} from '@/lib/utils/masks-and-validators';
import type {
  VendaFormData,
  FinalidadeCompra,
  VendaItemFormData,
  VendaComItens,
  VendaParcelaData,
  TipoVenda,
  ClienteOption,
  ProdutoOption,
} from '@/components/vendas/types';

function formatDateForInput(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function generateParcelasFromCondicao(
  cond: string,
  total: number,
  baseDate: Date = new Date(),
): VendaParcelaData[] {
  const diasList = parseCondicaoPagamento(cond);
  if (!diasList || diasList.length === 0) return [];

  const totalParcelas = diasList.length;
  const valBase = total > 0 ? parseFloat((total / totalParcelas).toFixed(2)) : 0;
  const valUltima = total > 0 ? parseFloat((total - (valBase * (totalParcelas - 1))).toFixed(2)) : 0;

  return diasList.map((dias, idx) => {
    const pNum = idx + 1;
    const dtVenc = new Date(baseDate.getTime());
    dtVenc.setDate(dtVenc.getDate() + dias);
    const val = pNum === totalParcelas && totalParcelas > 1 ? valUltima : valBase;

    return {
      parcela: pNum,
      dias,
      dataVencimento: formatDateForInput(dtVenc),
      valor: formatNumberPtBr(val, 2),
    };
  });
}

interface VendaFormProps {
  initialData?: Partial<VendaComItens> | null;
  clientes: ClienteOption[];
  produtos: ProdutoOption[];
  formasPagamento: { id: string; nome: string }[];
  onSave: (formData: VendaFormData) => Promise<{ success: boolean; error?: string }>;
  onCancel: () => void;
}

export function VendaForm({
  initialData,
  clientes,
  produtos,
  formasPagamento,
  onSave,
  onCancel,
}: VendaFormProps) {
  const isEditing = Boolean(initialData?.id);

  // Form state
  const [tipo, setTipo] = React.useState<TipoVenda>(initialData?.tipo as TipoVenda || 'PRE_VENDA');
  const [clienteId, setClienteId] = React.useState(initialData?.clienteId || '');
  const [clienteSearch, setClienteSearch] = React.useState('');
  const [showClienteDropdown, setShowClienteDropdown] = React.useState(false);
  const [formaPagamentoId, setFormaPagamentoId] = React.useState(initialData?.formaPagamentoId || '');
  const [condicaoPagamento, setCondicaoPagamento] = React.useState(initialData?.condicaoPagamento || '');
  const [finalidadeCompra, setFinalidadeCompra] = React.useState<FinalidadeCompra | ''>(initialData?.finalidadeCompra ?? '');
  const [descontoPercentual, setDescontoPercentual] = React.useState(() => {
    if (initialData?.descontoPercentual && parseFloat(initialData.descontoPercentual) > 0) {
      return formatNumberPtBr(initialData.descontoPercentual, 2);
    }
    return '';
  });
  const [descontoValor, setDescontoValor] = React.useState(() => {
    if (initialData?.descontoValor && parseFloat(initialData.descontoValor) > 0) {
      return formatNumberPtBr(initialData.descontoValor, 2);
    }
    return '';
  });
  const [lastEditedDiscount, setLastEditedDiscount] = React.useState<'PERCENT' | 'VALOR' | null>(() => {
    if (initialData?.descontoValor && parseFloat(initialData.descontoValor) > 0) return 'VALOR';
    if (initialData?.descontoPercentual && parseFloat(initialData.descontoPercentual) > 0) return 'PERCENT';
    return null;
  });
  const [acrescimo, setAcrescimo] = React.useState(() => {
    if (initialData?.acrescimo && parseFloat(initialData.acrescimo) > 0) {
      return formatNumberPtBr(initialData.acrescimo, 2);
    }
    return '';
  });
  const [valorFrete, setValorFrete] = React.useState(() => {
    if (initialData?.valorFrete && parseFloat(initialData.valorFrete) > 0) {
      return formatNumberPtBr(initialData.valorFrete, 2);
    }
    return '';
  });
  const [observacoes, setObservacoes] = React.useState(initialData?.observacoes || '');
  const [isSaving, setIsSaving] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);

  // Items
  const [itens, setItens] = React.useState<VendaItemFormData[]>(() => {
    if (initialData?.itens && initialData.itens.length > 0) {
      return initialData.itens.map((item) => ({
        produtoId: item.produtoId,
        produtoDescricao: item.produtoDescricao,
        produtoUnidade: item.produtoUnidade,
        quantidade: formatNumberPtBr(item.quantidade, 3) || String(item.quantidade),
        precoUnitario: formatNumberPtBr(item.precoUnitario, 2) || String(item.precoUnitario),
        descontoItemPercentual: item.descontoItemPercentual && parseFloat(String(item.descontoItemPercentual)) > 0
          ? formatNumberPtBr(item.descontoItemPercentual, 2)
          : '',
        descontoItemValor: item.descontoItemValor && parseFloat(String(item.descontoItemValor)) > 0
          ? formatNumberPtBr(item.descontoItemValor, 2)
          : '',
        valorTotalItem: item.valorTotalItem ? formatNumberPtBr(item.valorTotalItem, 2) : '',
        observacoes: item.observacoes || '',
      }));
    }
    return [];
  });

  // Add product item
  const [produtoSearch, setProdutoSearch] = React.useState('');
  const [showProdutoDropdown, setShowProdutoDropdown] = React.useState(false);

  // Selected client name
  const selectedCliente = clientes.find((c) => c.id === clienteId);

  // Client search
  const filteredClientes = React.useMemo(() => {
    if (!clienteSearch.trim()) return clientes.slice(0, 20);
    const search = clienteSearch.toLowerCase();
    return clientes
      .filter(
        (c) =>
          c.nomeRazaoSocial.toLowerCase().includes(search) ||
          (c.cpfCnpj && c.cpfCnpj.includes(search)) ||
          String(c.codigo).includes(search),
      )
      .slice(0, 20);
  }, [clientes, clienteSearch]);

  // Product search
  const filteredProdutos = React.useMemo(() => {
    if (!produtoSearch.trim()) return produtos.slice(0, 20);
    const search = produtoSearch.toLowerCase();
    return produtos
      .filter(
        (p) =>
          p.descricao.toLowerCase().includes(search) ||
          String(p.codigo).includes(search),
      )
      .slice(0, 20);
  }, [produtos, produtoSearch]);

  // Add product to items
  const handleAddProduto = (produto: ProdutoOption) => {
    const existing = itens.find((i) => i.produtoId === produto.id);
    if (existing) {
      const currentQty = parseCurrencyInput(existing.quantidade) || 0;
      setItens(
        itens.map((i) =>
          i.produtoId === produto.id
            ? { ...i, quantidade: formatNumberPtBr(currentQty + 1, 3) }
            : i,
        ),
      );
    } else {
      setItens([
        ...itens,
        {
          produtoId: produto.id,
          produtoDescricao: produto.descricao,
          produtoUnidade: produto.unidadeMedida,
          quantidade: '1,000',
          precoUnitario: formatNumberPtBr(produto.precoVenda || '0', 2),
          descontoItemPercentual: '',
          descontoItemValor: '',
          observacoes: '',
        },
      ]);
    }
    setProdutoSearch('');
    setShowProdutoDropdown(false);
  };

  // Remove item
  const handleRemoveItem = (index: number) => {
    setItens(itens.filter((_, i) => i !== index));
  };

  // Update item field with appropriate mask
  const handleUpdateItem = (index: number, field: keyof VendaItemFormData, rawValue: string) => {
    let formattedValue = rawValue;
    if (field === 'quantidade') {
      formattedValue = maskDecimal(rawValue, 3);
    } else if (field === 'precoUnitario') {
      formattedValue = maskCurrency(rawValue);
    } else if (field === 'descontoItemPercentual') {
      formattedValue = maskDecimal(rawValue, 2);
    } else if (field === 'descontoItemValor') {
      formattedValue = maskCurrency(rawValue);
    }
    setItens(
      itens.map((item, i) => (i === index ? { ...item, [field]: formattedValue } : item)),
    );
  };

  // Calculate item total
  const calcItemTotal = (item: VendaItemFormData): number => {
    const qty = parseCurrencyInput(item.quantidade) || 0;
    const price = parseCurrencyInput(item.precoUnitario) || 0;
    const descPct = parseCurrencyInput(item.descontoItemPercentual) || 0;
    let descVal = parseCurrencyInput(item.descontoItemValor) || 0;
    const bruto = qty * price;
    if (descPct > 0) descVal = bruto * (descPct / 100);
    return bruto - descVal;
  };

  // Totals
  const subtotal = React.useMemo(() => {
    return itens.reduce((acc, item) => acc + calcItemTotal(item), 0);
  }, [itens]);

  // Sincronização de desconto ao digitar
  const handleDescontoPercentualChange = (maskedValue: string) => {
    setLastEditedDiscount('PERCENT');
    setDescontoPercentual(maskedValue);
    const pct = parseCurrencyInput(maskedValue);
    if (subtotal > 0 && maskedValue.trim() !== '') {
      const val = (subtotal * pct) / 100;
      setDescontoValor(val === 0 && maskedValue === '0' ? '0,00' : formatNumberPtBr(val, 2));
    } else if (maskedValue.trim() === '') {
      setDescontoValor('');
    } else {
      setDescontoValor('0,00');
    }
  };

  const handleDescontoValorChange = (maskedValue: string) => {
    setLastEditedDiscount('VALOR');
    setDescontoValor(maskedValue);
    const val = parseCurrencyInput(maskedValue);
    if (subtotal > 0 && maskedValue.trim() !== '') {
      const pct = (val / subtotal) * 100;
      setDescontoPercentual(val === 0 && maskedValue === '0' ? '0,00' : formatNumberPtBr(pct, 2));
    } else if (maskedValue.trim() === '') {
      setDescontoPercentual('');
    } else {
      setDescontoPercentual('0,00');
    }
  };

  // Recalcular quando o subtotal dos itens mudar
  const prevSubtotalRef = React.useRef(subtotal);
  React.useEffect(() => {
    if (prevSubtotalRef.current !== subtotal) {
      prevSubtotalRef.current = subtotal;
      if (subtotal > 0) {
        if (lastEditedDiscount === 'VALOR') {
          const val = parseCurrencyInput(descontoValor);
          if (val > 0) {
            const pct = (val / subtotal) * 100;
            setDescontoPercentual(formatNumberPtBr(pct, 2));
          }
        } else if (lastEditedDiscount === 'PERCENT') {
          const pct = parseCurrencyInput(descontoPercentual);
          if (pct > 0) {
            const val = (subtotal * pct) / 100;
            setDescontoValor(formatNumberPtBr(val, 2));
          }
        }
      }
    }
  }, [subtotal, lastEditedDiscount, descontoPercentual, descontoValor]);

  const descValGeral = parseCurrencyInput(descontoValor);
  const descPctGeral = parseCurrencyInput(descontoPercentual);
  const acrescimoVal = parseCurrencyInput(acrescimo);
  const freteVal = parseCurrencyInput(valorFrete);
  const valorTotal = Math.max(0, subtotal - descValGeral + acrescimoVal + freteVal);

  const formatCurrency = (val: number) => {
    return val.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  };

  // Estado de prévia das parcelas
  const [parcelas, setParcelas] = React.useState<VendaParcelaData[]>(() => {
    if (initialData?.parcelas && Array.isArray(initialData.parcelas) && initialData.parcelas.length > 0) {
      return initialData.parcelas.map((p) => ({
        parcela: p.parcela,
        dias: p.dias,
        dataVencimento: p.dataVencimento ? p.dataVencimento.split('T')[0] : formatDateForInput(new Date()),
        valor: formatNumberPtBr(p.valor, 2) || String(p.valor || '0,00'),
      }));
    }
    return [];
  });

  const isInitialMount = React.useRef(true);

  // Recalcular prévia automaticamente ao alterar condição de pagamento ou valor total da venda
  React.useEffect(() => {
    if (isInitialMount.current) {
      isInitialMount.current = false;
      if (parcelas.length > 0) return;
    }

    if (condicaoPagamento.trim()) {
      const generated = generateParcelasFromCondicao(condicaoPagamento, valorTotal);
      setParcelas(generated);
    } else {
      setParcelas([]);
    }
  }, [condicaoPagamento, valorTotal]);

  // Edição manual de data de vencimento
  const handleParcelaDataChange = (index: number, novaData: string) => {
    setParcelas((prev) => {
      const copy = [...prev];
      copy[index] = { ...copy[index], dataVencimento: novaData };
      return copy;
    });
  };

  // Edição manual de valor com máscara PT-BR e ajuste automático da última parcela
  const handleParcelaValorChange = (index: number, rawValor: string) => {
    const maskedVal = maskCurrency(rawValor);
    setParcelas((prev) => {
      const copy = [...prev];
      copy[index] = { ...copy[index], valor: maskedVal };

      // Se houver mais de 1 parcela e a parcela editada não for a última, ajusta a última parcela com a diferença
      if (copy.length > 1 && index < copy.length - 1) {
        const lastIdx = copy.length - 1;
        let sumBeforeLast = 0;
        for (let i = 0; i < lastIdx; i++) {
          sumBeforeLast += parseCurrencyInput(copy[i].valor);
        }
        const diffLast = Math.max(0, parseFloat((valorTotal - sumBeforeLast).toFixed(2)));
        copy[lastIdx] = { ...copy[lastIdx], valor: formatNumberPtBr(diffLast, 2) };
      }

      return copy;
    });
  };

  const somaParcelas = React.useMemo(() => {
    return parcelas.reduce((acc, p) => acc + parseCurrencyInput(p.valor), 0);
  }, [parcelas]);

  // Submit
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (itens.length === 0) {
      setFormError('Adicione pelo menos um produto à venda.');
      return;
    }

    setIsSaving(true);
    try {
      const formData: VendaFormData = {
        tipo,
        clienteId: clienteId || undefined,
        clienteNome: selectedCliente?.nomeRazaoSocial || undefined,
        formaPagamentoId: formaPagamentoId || undefined,
        condicaoPagamento: condicaoPagamento || undefined,
        parcelas: parcelas.length > 0
          ? parcelas.map((p) => ({
              parcela: p.parcela,
              dias: p.dias,
              dataVencimento: p.dataVencimento,
              valor: parseCurrencyInput(p.valor).toFixed(2),
            }))
          : undefined,
        descontoPercentual: descPctGeral > 0 ? descPctGeral.toString() : '0',
        descontoValor: descValGeral.toFixed(2),
        acrescimo: acrescimoVal.toFixed(2),
        valorFrete: freteVal.toFixed(2),
        finalidadeCompra: finalidadeCompra || null,
        observacoes,
        itens: itens.map((it) => ({
          ...it,
          quantidade: parseCurrencyInput(it.quantidade),
          precoUnitario: parseCurrencyInput(it.precoUnitario).toFixed(2),
          descontoItemPercentual: parseCurrencyInput(it.descontoItemPercentual).toString(),
          descontoItemValor: parseCurrencyInput(it.descontoItemValor).toFixed(2),
        })),
      };

      const result = await onSave(formData);
      if (!result.success) {
        setFormError(result.error || 'Erro ao salvar.');
      }
    } catch {
      setFormError('Erro inesperado ao salvar.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {/* Error */}
      {formError && (
        <div className="rounded-3 border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-700 dark:text-rose-300 font-semibold animate-in slide-in-from-top-2">
          {formError}
        </div>
      )}

      {/* ─── Seção 1: Identificação ─── */}
      <div>
        <div className="flex items-center gap-2 mb-3.5">
          <FileText size={16} className="text-accent-9" />
          <h3 className="text-sm xl:text-base font-bold text-fg-primary">Identificação da Venda</h3>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {/* Tipo */}
          <div className="space-y-1.5">
            <label className="text-xs xl:text-[13px] font-semibold text-fg-primary">Tipo *</label>
            <select
              value={tipo}
              onChange={(e) => setTipo(e.target.value as TipoVenda)}
              className="w-full h-10 rounded-3 border border-border bg-surface px-3 text-xs xl:text-[13px] text-fg-primary focus:ring-2 focus:ring-accent-9/30 focus:border-accent-9 transition-colors cursor-pointer"
            >
              <option value="PRE_VENDA">Pré-venda</option>
              <option value="VENDA">Venda</option>
            </select>
          </div>

          {/* Cliente */}
          <div className="space-y-1.5 relative sm:col-span-2">
            <label className="text-xs xl:text-[13px] font-semibold text-fg-primary">Cliente</label>
            <div className="relative">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-muted" />
              <input
                type="text"
                placeholder={selectedCliente ? selectedCliente.nomeRazaoSocial : 'Buscar cliente por nome ou CPF/CNPJ...'}
                value={clienteSearch}
                onChange={(e) => {
                  setClienteSearch(e.target.value);
                  setShowClienteDropdown(true);
                }}
                onFocus={() => setShowClienteDropdown(true)}
                className={`w-full h-10 rounded-3 border border-border bg-surface pl-9 pr-8 text-xs xl:text-[13px] text-fg-primary focus:ring-2 focus:ring-accent-9/30 focus:border-accent-9 transition-colors ${selectedCliente ? 'font-semibold' : ''}`}
              />
              {selectedCliente && (
                <button
                  type="button"
                  onClick={() => {
                    setClienteId('');
                    setClienteSearch('');
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-fg-muted hover:text-fg-primary cursor-pointer text-base"
                >
                  ×
                </button>
              )}
            </div>
            {showClienteDropdown && filteredClientes.length > 0 && (
              <div className="absolute z-20 top-full mt-1 w-full max-h-48 overflow-y-auto rounded-3 border border-border bg-surface shadow-lg">
                {filteredClientes.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      setClienteId(c.id);
                      setClienteSearch('');
                      setShowClienteDropdown(false);
                    }}
                    className="w-full text-left px-3 py-2 text-xs xl:text-[13px] hover:bg-brand-100 transition-colors cursor-pointer"
                  >
                    <span className="font-mono text-fg-muted mr-2">#{String(c.codigo).padStart(3, '0')}</span>
                    <span className="font-semibold text-fg-primary">{c.nomeRazaoSocial}</span>
                    {c.cpfCnpj && <span className="text-fg-muted ml-2">({c.cpfCnpj})</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ─── Seção 2: Itens ─── */}
      <div>
        <div className="flex items-center justify-between mb-3.5">
          <div className="flex items-center gap-2">
            <ShoppingCart size={16} className="text-accent-9" />
            <h3 className="text-sm xl:text-base font-bold text-fg-primary">Itens da Venda</h3>
            <span className="text-xs xl:text-[13px] text-fg-muted">({itens.length} {itens.length === 1 ? 'item' : 'itens'})</span>
          </div>
        </div>

        {/* Add product */}
        <div className="relative mb-4">
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Package size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-muted" />
              <input
                type="text"
                placeholder="Buscar produto por nome ou código para adicionar..."
                value={produtoSearch}
                onChange={(e) => {
                  setProdutoSearch(e.target.value);
                  setShowProdutoDropdown(true);
                }}
                onFocus={() => setShowProdutoDropdown(true)}
                className="w-full h-10 rounded-3 border border-border bg-surface pl-9 pr-3 text-xs xl:text-[13px] text-fg-primary focus:ring-2 focus:ring-accent-9/30 focus:border-accent-9 transition-colors"
              />
            </div>
          </div>
          {showProdutoDropdown && produtoSearch.trim() && filteredProdutos.length > 0 && (
            <div className="absolute z-20 top-full mt-1 w-full max-h-60 overflow-y-auto rounded-3 border border-border bg-surface shadow-lg">
              {filteredProdutos.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => handleAddProduto(p)}
                  className="w-full text-left px-3.5 py-2.5 text-xs xl:text-[13px] hover:bg-brand-100 transition-colors border-b border-border/40 last:border-0 cursor-pointer"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="font-mono text-fg-muted mr-2">#{String(p.codigo).padStart(3, '0')}</span>
                      <span className="font-semibold text-fg-primary">{p.descricao}</span>
                      <span className="text-fg-muted ml-2">({p.unidadeMedida})</span>
                    </div>
                    <div className="text-right">
                      <span className="font-bold font-mono text-fg-primary">
                        {parseFloat(String(p.precoVenda || '0')).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                      </span>
                      <span className="text-fg-muted ml-2 text-[11px]">
                        Estoque: {parseFloat(String(p.estoqueAtual || '0')).toFixed(0)}
                      </span>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Items table */}
        {itens.length > 0 ? (
          <div className="overflow-x-auto rounded-3 border border-border">
            <table className="w-full text-left text-xs xl:text-[13px]">
              <thead className="bg-brand-50 border-b border-border text-fg-muted font-semibold text-[11px] xl:text-xs uppercase tracking-wider">
                <tr>
                  <th className="px-3 py-2.5 w-8">#</th>
                  <th className="px-3 py-2.5">Produto</th>
                  <th className="px-3 py-2.5 w-24 text-center">Qtd</th>
                  <th className="px-3 py-2.5 w-32 text-right">Preço Unit.</th>
                  <th className="px-3 py-2.5 w-24 text-center">Desc %</th>
                  <th className="px-3 py-2.5 w-32 text-right">Total Item</th>
                  <th className="px-3 py-2.5 w-10"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {itens.map((item, index) => (
                  <tr key={index} className="hover:bg-brand-50/50 transition-colors">
                    <td className="px-3 py-2.5 font-mono text-fg-muted">{index + 1}</td>
                    <td className="px-3 py-2.5">
                      <div className="font-semibold text-fg-primary">{item.produtoDescricao}</div>
                      <div className="text-[11px] text-fg-muted">{item.produtoUnidade}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      <input
                        type="text"
                        inputMode="decimal"
                        value={item.quantidade}
                        onChange={(e) => handleUpdateItem(index, 'quantidade', e.target.value)}
                        placeholder="1,000"
                        className="w-full h-8 rounded-2 border border-border bg-surface px-2 text-xs xl:text-[13px] font-mono font-bold text-center text-fg-primary focus:ring-1 focus:ring-accent-9/30"
                      />
                    </td>
                    <td className="px-3 py-2.5">
                      <input
                        type="text"
                        inputMode="numeric"
                        value={item.precoUnitario}
                        onChange={(e) => handleUpdateItem(index, 'precoUnitario', e.target.value)}
                        placeholder="0,00"
                        className="w-full h-8 rounded-2 border border-border bg-surface px-2 text-xs xl:text-[13px] font-mono text-right text-fg-primary focus:ring-1 focus:ring-accent-9/30"
                      />
                    </td>
                    <td className="px-3 py-2.5">
                      <input
                        type="text"
                        inputMode="decimal"
                        value={item.descontoItemPercentual}
                        onChange={(e) => handleUpdateItem(index, 'descontoItemPercentual', e.target.value)}
                        placeholder="0,00"
                        className="w-full h-8 rounded-2 border border-border bg-surface px-2 text-xs xl:text-[13px] font-mono text-center text-fg-primary focus:ring-1 focus:ring-accent-9/30"
                      />
                    </td>
                    <td className="px-3 py-2.5 text-right font-bold font-mono text-fg-primary">
                      {formatCurrency(calcItemTotal(item))}
                    </td>
                    <td className="px-3 py-2.5">
                      <button
                        type="button"
                        onClick={() => handleRemoveItem(index)}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-2 text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer"
                      >
                        <Trash2 size={13} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="text-center py-10 rounded-3 border border-dashed border-border/80">
            <Package size={32} className="mx-auto text-fg-muted/40 mb-2" />
            <p className="text-xs xl:text-[13px] text-fg-muted font-semibold">Nenhum produto adicionado</p>
            <p className="text-[11px] text-fg-muted mt-1">Use a busca acima para adicionar produtos à venda.</p>
          </div>
        )}
      </div>

      {/* ─── Seção 3: Financeiro ─── */}
      <div>
        <div className="flex items-center gap-2 mb-3.5">
          <Calculator size={16} className="text-accent-9" />
          <h3 className="text-sm xl:text-base font-bold text-fg-primary">Resumo Financeiro</h3>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {/* Desconto % */}
          <div className="space-y-1.5">
            <label className="text-xs xl:text-[13px] font-semibold text-fg-primary">Desconto (%)</label>
            <Input
              type="text"
              inputMode="decimal"
              value={descontoPercentual}
              onChange={(e) => handleDescontoPercentualChange(e.target.value)}
              placeholder="0,00"
              className="h-10 text-xs xl:text-[13px] font-mono"
            />
          </div>

          {/* Desconto R$ */}
          <div className="space-y-1.5">
            <label className="text-xs xl:text-[13px] font-semibold text-fg-primary">Desconto (R$)</label>
            <Input
              type="text"
              inputMode="numeric"
              value={descontoValor}
              onChange={(e) => handleDescontoValorChange(e.target.value)}
              placeholder="0,00"
              className="h-10 text-xs xl:text-[13px] font-mono"
            />
          </div>

          {/* Acréscimo */}
          <div className="space-y-1.5">
            <label className="text-xs xl:text-[13px] font-semibold text-fg-primary">Acréscimo (R$)</label>
            <Input
              type="text"
              inputMode="numeric"
              value={acrescimo}
              onChange={(e) => setAcrescimo(maskCurrency(e.target.value))}
              placeholder="0,00"
              className="h-10 text-xs xl:text-[13px] font-mono"
            />
          </div>

          {/* Frete */}
          <div className="space-y-1.5">
            <label className="text-xs xl:text-[13px] font-semibold text-fg-primary">Frete (R$)</label>
            <Input
              type="text"
              inputMode="numeric"
              value={valorFrete}
              onChange={(e) => setValorFrete(maskCurrency(e.target.value))}
              placeholder="0,00"
              className="h-10 text-xs xl:text-[13px] font-mono"
            />
          </div>
        </div>

        {/* Totals summary */}
        <div className="mt-4 rounded-4 border border-border bg-brand-50 p-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs xl:text-[13px]">
            <div>
              <span className="text-fg-muted font-medium">Subtotal</span>
              <div className="font-mono font-bold text-fg-primary text-sm xl:text-base">{formatCurrency(subtotal)}</div>
            </div>
            <div>
              <span className="text-fg-muted font-medium">Desconto</span>
              <div className="font-mono font-bold text-rose-600 dark:text-rose-400 text-sm xl:text-base">- {formatCurrency(descValGeral)}</div>
            </div>
            <div>
              <span className="text-fg-muted font-medium">Acréscimo + Frete</span>
              <div className="font-mono font-bold text-fg-primary text-sm xl:text-base">+ {formatCurrency(acrescimoVal + freteVal)}</div>
            </div>
            <div className="rounded-3 bg-accent-9/10 p-2.5 -m-1">
              <span className="text-accent-9 font-bold text-[10px] xl:text-[11px] uppercase tracking-wider">Total Geral</span>
              <div className="font-mono font-bold text-accent-9 text-base xl:text-lg">{formatCurrency(valorTotal)}</div>
            </div>
          </div>
        </div>
      </div>

      {/* ─── Seção 4: Pagamento ─── */}
      <div className="space-y-3">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {/* Forma de Pagamento */}
          <div className="space-y-1.5">
            <label className="text-xs xl:text-[13px] font-semibold text-fg-primary">Forma de Pagamento</label>
            <select
              value={formaPagamentoId}
              onChange={(e) => setFormaPagamentoId(e.target.value)}
              className="w-full h-10 rounded-3 border border-border bg-surface px-3 text-xs xl:text-[13px] text-fg-primary focus:ring-2 focus:ring-accent-9/30 focus:border-accent-9 transition-colors cursor-pointer"
            >
              <option value="">Selecione...</option>
              {formasPagamento.map((fp) => (
                <option key={fp.id} value={fp.id}>{fp.nome}</option>
              ))}
            </select>
          </div>

          {/* Condição */}
          <div className="space-y-1.5">
            <label className="text-xs xl:text-[13px] font-semibold text-fg-primary">Condição de Pagamento</label>
            <Input
              value={condicaoPagamento}
              onChange={(e) => setCondicaoPagamento(e.target.value)}
              placeholder="Ex: À vista, 30/60/90, 10 dias, 3x..."
              className="h-10 text-xs xl:text-[13px]"
            />
          </div>

          {/* Finalidade da compra (define o consumidor final da NF-e) */}
          <div className="space-y-1.5">
            <label htmlFor="venda-finalidade-compra" className="text-xs xl:text-[13px] font-semibold text-fg-primary">Finalidade da Compra</label>
            <select
              id="venda-finalidade-compra"
              value={finalidadeCompra}
              onChange={(e) => setFinalidadeCompra(e.target.value as FinalidadeCompra | '')}
              aria-describedby="venda-finalidade-compra-ajuda"
              className="w-full h-10 rounded-3 border border-border bg-surface px-3 text-xs xl:text-[13px] text-fg-primary focus:ring-2 focus:ring-accent-9/30 focus:border-accent-9 transition-colors cursor-pointer"
            >
              <option value="">Não informada</option>
              <option value="USO_PROPRIO">Uso próprio (consumidor final)</option>
              <option value="REVENDA">Revenda</option>
            </select>
            <p id="venda-finalidade-compra-ajuda" className="text-[11px] text-fg-muted">Obrigatória para emitir NF-e.</p>
          </div>
        </div>

        {/* Prévia de Parcelas Editável */}
        {parcelas.length > 0 && (
          <div className="rounded-lg border border-border/80 bg-surface-subtle/40 p-3.5 space-y-3 animate-in fade-in-50">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CalendarDays className="h-4 w-4 text-accent-9" />
                <span className="text-xs xl:text-[13px] font-bold text-fg-primary">
                  Prévia do Parcelamento ({parcelas.length} {parcelas.length === 1 ? 'parcela' : 'parcelas'})
                </span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setParcelas(generateParcelasFromCondicao(condicaoPagamento, valorTotal))}
                className="h-7 px-2 text-[11px] text-fg-muted hover:text-fg-primary gap-1 cursor-pointer"
                title="Restaurar datas e valores calculados automaticamente"
              >
                <RotateCcw className="h-3 w-3" />
                Restaurar padrão
              </Button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2.5">
              {parcelas.map((p, idx) => (
                <div
                  key={idx}
                  className="rounded-md border border-border bg-surface p-2.5 shadow-sm space-y-2"
                >
                  <div className="flex items-center justify-between text-xs font-semibold text-fg-primary pb-1 border-b border-border/50">
                    <span className="flex items-center gap-1.5">
                      <span className="w-5 h-5 rounded-full bg-accent-9/10 text-accent-9 flex items-center justify-center text-[10px] font-bold">
                        {p.parcela}
                      </span>
                      Parcela {p.parcela}/{parcelas.length}
                    </span>
                    {p.dias !== undefined && (
                      <span className="text-[10px] text-fg-muted font-normal">
                        +{p.dias}d
                      </span>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <div>
                      <label className="text-[10px] font-medium text-fg-muted block mb-0.5">Vencimento</label>
                      <Input
                        type="date"
                        value={p.dataVencimento}
                        onChange={(e) => handleParcelaDataChange(idx, e.target.value)}
                        className="h-8 text-xs px-2 cursor-pointer"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-medium text-fg-muted block mb-0.5">Valor (R$)</label>
                      <Input
                        type="text"
                        inputMode="numeric"
                        value={p.valor}
                        onChange={(e) => handleParcelaValorChange(idx, e.target.value)}
                        placeholder="0,00"
                        className="h-8 text-xs px-2 font-semibold text-fg-primary text-right font-mono"
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* Rodapé com total das parcelas */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/60 text-xs">
              <div className="text-fg-muted">
                Soma das parcelas:{' '}
                <strong className={`font-bold ${Math.abs(somaParcelas - valorTotal) > 0.01 ? 'text-amber-500' : 'text-emerald-500'}`}>
                  {formatCurrency(somaParcelas)}
                </strong>
                {Math.abs(somaParcelas - valorTotal) <= 0.01 && (
                  <span className="ml-2 text-[11px] text-emerald-500 font-medium">✓ Fecha com o total</span>
                )}
              </div>
              {Math.abs(somaParcelas - valorTotal) > 0.01 && (
                <span className="text-[11px] text-amber-500 font-medium flex items-center gap-1">
                  Aviso: A soma das parcelas difere do total da venda ({formatCurrency(valorTotal)})
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* ─── Seção 5: Observações ─── */}
      <div className="space-y-1.5">
        <label className="text-xs xl:text-[13px] font-semibold text-fg-primary">Observações</label>
        <textarea
          value={observacoes}
          onChange={(e) => setObservacoes(e.target.value)}
          placeholder="Observações gerais da venda..."
          rows={3}
          className="w-full rounded-3 border border-border bg-surface px-3 py-2 text-xs xl:text-[13px] text-fg-primary placeholder:text-fg-muted focus:ring-2 focus:ring-accent-9/30 focus:border-accent-9 transition-colors resize-none"
        />
      </div>

      {/* ─── Actions ─── */}
      <div className="flex items-center justify-end gap-3 pt-4 border-t border-border">
        <Button type="button" variant="outline" onClick={onCancel} className="h-9 px-4 text-xs xl:text-[13px] cursor-pointer">
          Cancelar
        </Button>
        <Button type="submit" disabled={isSaving} className="gap-2 h-9 px-5 text-xs xl:text-[13px] cursor-pointer">
          {isSaving ? (
            <div className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full" />
          ) : (
            <CheckCircle2 size={15} />
          )}
          <span>{isEditing ? 'Salvar Alterações' : 'Registrar Venda'}</span>
        </Button>
      </div>
    </form>
  );
}
