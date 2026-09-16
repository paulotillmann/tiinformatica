'use client';

import { useState, useEffect, useMemo, Suspense, type FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  ShoppingBag,
  User,
  Package,
  Plus,
  Minus,
  Trash2,
  Search,
  CreditCard,
  CheckCircle2,
  Loader2,
  Tag,
  DollarSign,
  FileText,
  Percent,
  ChevronDown,
  ChevronUp,
  X,
  Sparkles,
  Printer,
  RotateCcw,
  List,
} from 'lucide-react';
import {
  getClientesForSelectAction,
  getProdutosForSelectAction,
  getFormasPagamentoForSelectAction,
  createVendaAction,
  getVendaByIdAction,
} from '@/app/actions/vendas';
import { generateVendaPdf } from '@/lib/utils/venda-pdf';
import type {
  ClienteOption,
  ProdutoOption,
  TipoVenda,
  VendaFormData,
  VendaItemFormData,
  VendaComItens,
} from '@/components/vendas/types';
import { toast } from 'sonner';
import { cn } from '@/lib/utils/cn';

function MobileNovaVendaContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const paramClienteId = searchParams.get('clienteId');

  // Loading states
  const [loadingInit, setLoadingInit] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Success Modal State
  const [createdVenda, setCreatedVenda] = useState<VendaComItens | null>(null);
  const [showSuccessModal, setShowSuccessModal] = useState(false);

  // Data lists
  const [clientes, setClientes] = useState<ClienteOption[]>([]);
  const [produtos, setProdutos] = useState<ProdutoOption[]>([]);
  const [formasPagamento, setFormasPagamento] = useState<{ id: string; nome: string }[]>([]);

  // Form State
  const [tipo, setTipo] = useState<TipoVenda>('VENDA');
  const [clienteId, setClienteId] = useState(paramClienteId || '');
  const [clienteSearch, setClienteSearch] = useState('');
  const [showClienteList, setShowClienteList] = useState(false);

  // Selected Products
  const [itens, setItens] = useState<VendaItemFormData[]>([]);
  const [produtoSearch, setProdutoSearch] = useState('');
  const [showProdutoList, setShowProdutoList] = useState(false);

  // Payment
  const [formaPagamentoId, setFormaPagamentoId] = useState('');
  const [condicaoPagamento, setCondicaoPagamento] = useState('À vista');

  // Extras
  const [descontoValor, setDescontoValor] = useState('0');
  const [descontoPercentual, setDescontoPercentual] = useState('0');
  const [lastEditedDiscount, setLastEditedDiscount] = useState<'VALOR' | 'PERCENT' | null>(null);
  const [acrescimo, setAcrescimo] = useState('0');
  const [valorFrete, setValorFrete] = useState('0');
  const [observacoes, setObservacoes] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Load select options
  useEffect(() => {
    async function loadSelects() {
      setLoadingInit(true);
      try {
        const [cliRes, prodRes, fpRes] = await Promise.all([
          getClientesForSelectAction(),
          getProdutosForSelectAction(),
          getFormasPagamentoForSelectAction(),
        ]);

        if (cliRes.success && cliRes.data) {
          setClientes(cliRes.data);
          if (paramClienteId && cliRes.data.some((c) => c.id === paramClienteId)) {
            setClienteId(paramClienteId);
          }
        }
        if (prodRes.success && prodRes.data) setProdutos(prodRes.data);
        if (fpRes.success && fpRes.data) {
          setFormasPagamento(fpRes.data);
          if (fpRes.data.length > 0) {
            setFormaPagamentoId(fpRes.data[0].id);
          }
        }
      } catch {
        toast.error('Erro ao carregar dados do formulário.');
      } finally {
        setLoadingInit(false);
      }
    }

    loadSelects();
  }, []);

  // Filtered clients
  const filteredClientes = useMemo(() => {
    if (!clienteSearch.trim()) return clientes.slice(0, 15);
    const q = clienteSearch.toLowerCase();
    return clientes
      .filter(
        (c) =>
          c.nomeRazaoSocial.toLowerCase().includes(q) ||
          (c.cpfCnpj && c.cpfCnpj.includes(q)) ||
          String(c.codigo).includes(q)
      )
      .slice(0, 15);
  }, [clientes, clienteSearch]);

  const selectedCliente = clientes.find((c) => c.id === clienteId);

  // Filtered products
  const filteredProdutos = useMemo(() => {
    if (!produtoSearch.trim()) return produtos.slice(0, 15);
    const q = produtoSearch.toLowerCase();
    return produtos
      .filter(
        (p) =>
          p.descricao.toLowerCase().includes(q) ||
          String(p.codigo).includes(q)
      )
      .slice(0, 15);
  }, [produtos, produtoSearch]);

  // Add Product Item
  function handleAddProduct(p: ProdutoOption) {
    const existingIndex = itens.findIndex((i) => i.produtoId === p.id);
    if (existingIndex >= 0) {
      const updated = [...itens];
      const currentQty = parseFloat(String(updated[existingIndex].quantidade)) || 0;
      updated[existingIndex].quantidade = (currentQty + 1).toString();
      setItens(updated);
      toast.info(`Quantidade de "${p.descricao}" aumentada.`);
    } else {
      setItens((prev) => [
        ...prev,
        {
          produtoId: p.id,
          produtoDescricao: p.descricao,
          produtoUnidade: p.unidadeMedida || 'UND',
          quantidade: '1',
          precoUnitario: p.precoVenda || '0',
          descontoItemPercentual: '0',
          descontoItemValor: '0',
          observacoes: '',
        },
      ]);
      toast.success(`"${p.descricao}" adicionado.`);
    }

    setProdutoSearch('');
    setShowProdutoList(false);
  }

  // Update item quantity
  function handleQtyChange(index: number, delta: number) {
    const updated = [...itens];
    const current = parseFloat(String(updated[index].quantidade)) || 0;
    const next = Math.max(1, current + delta);
    updated[index].quantidade = next.toString();
    setItens(updated);
  }

  function handleDirectQtyChange(index: number, val: string) {
    const updated = [...itens];
    updated[index].quantidade = val;
    setItens(updated);
  }

  // Remove item
  function handleRemoveItem(index: number) {
    setItens((prev) => prev.filter((_, i) => i !== index));
  }

  // Calculate totals
  const calcItemTotal = (item: VendaItemFormData): number => {
    const qty = parseFloat(String(item.quantidade)) || 0;
    const price = parseFloat(String(item.precoUnitario)) || 0;
    const descPct = parseFloat(String(item.descontoItemPercentual)) || 0;
    let descVal = parseFloat(String(item.descontoItemValor)) || 0;
    const bruto = qty * price;
    if (descPct > 0) descVal = bruto * (descPct / 100);
    return Math.max(0, bruto - descVal);
  };

  const subtotal = useMemo(() => {
    return itens.reduce((acc, item) => acc + calcItemTotal(item), 0);
  }, [itens]);

  // Discount sync
  const handleDescontoPercentualChange = (value: string) => {
    setLastEditedDiscount('PERCENT');
    setDescontoPercentual(value);
    const pct = parseFloat(value) || 0;
    if (subtotal > 0 && value.trim() !== '') {
      const val = (subtotal * pct) / 100;
      setDescontoValor(val === 0 && value === '0' ? '0' : (Math.round(val * 100) / 100).toString());
    } else if (value.trim() === '') {
      setDescontoValor('');
    } else {
      setDescontoValor('0');
    }
  };

  const handleDescontoValorChange = (value: string) => {
    setLastEditedDiscount('VALOR');
    setDescontoValor(value);
    const val = parseFloat(value) || 0;
    if (subtotal > 0 && value.trim() !== '') {
      const pct = (val / subtotal) * 100;
      const roundedPct = Math.round(pct * 100) / 100;
      setDescontoPercentual(val === 0 && value === '0' ? '0' : roundedPct.toString());
    } else if (value.trim() === '') {
      setDescontoPercentual('');
    } else {
      setDescontoPercentual('0');
    }
  };

  const descValGeral = parseFloat(descontoValor) || 0;
  const descPctGeral = parseFloat(descontoPercentual) || 0;
  const acrescimoVal = parseFloat(acrescimo) || 0;
  const freteVal = parseFloat(valorFrete) || 0;
  const valorTotal = Math.max(0, subtotal - descValGeral + acrescimoVal + freteVal);

  const formatCurrency = (val: number) => {
    return val.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  };

  // Reset Form for another sale
  function handleResetForm() {
    setTipo('VENDA');
    setClienteId('');
    setClienteSearch('');
    setItens([]);
    setProdutoSearch('');
    setDescontoValor('0');
    setDescontoPercentual('0');
    setLastEditedDiscount(null);
    setAcrescimo('0');
    setValorFrete('0');
    setObservacoes('');
    setCreatedVenda(null);
    setShowSuccessModal(false);
  }

  // Submit
  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();

    if (itens.length === 0) {
      toast.error('Adicione pelo menos um produto à venda.');
      return;
    }

    setIsSubmitting(true);

    try {
      const formData: VendaFormData = {
        tipo,
        status: tipo === 'ORCAMENTO' ? 'RASCUNHO' : 'FATURADA',
        clienteId: clienteId || undefined,
        clienteNome: selectedCliente?.nomeRazaoSocial || 'Consumidor Final',
        formaPagamentoId: formaPagamentoId || undefined,
        condicaoPagamento: condicaoPagamento.trim() || undefined,
        descontoPercentual: descPctGeral > 0 ? descPctGeral.toString() : '0',
        descontoValor: descValGeral.toFixed(2),
        acrescimo: acrescimoVal > 0 ? acrescimoVal.toString() : '0',
        valorFrete: freteVal > 0 ? freteVal.toString() : '0',
        observacoes: observacoes.trim() || undefined,
        itens,
      };

      const res = await createVendaAction(formData);

      if (!res.success || !res.data) {
        toast.error(res.error || 'Erro ao registrar venda.');
        setIsSubmitting(false);
        return;
      }

      // Fetch full sale to have all items and details ready for receipt printing
      let fullVenda: VendaComItens | null = null;
      try {
        const fullRes = await getVendaByIdAction(res.data.id);
        if (fullRes.success && fullRes.data) {
          fullVenda = fullRes.data;
        }
      } catch {
        // fallback to created data
      }

      if (!fullVenda) {
        fullVenda = {
          ...res.data,
          itens: itens.map((item, idx) => ({
            id: `item-${idx}`,
            vendaId: res.data!.id,
            produtoId: item.produtoId,
            produtoDescricao: item.produtoDescricao,
            produtoUnidade: item.produtoUnidade,
            quantidade: String(item.quantidade),
            precoUnitario: String(item.precoUnitario),
            descontoItemPercentual: String(item.descontoItemPercentual || '0'),
            descontoItemValor: String(item.descontoItemValor || '0'),
            valorTotalItem: String(calcItemTotal(item)),
            observacoes: item.observacoes || null,
            ordem: idx,
            createdAt: new Date(),
          })),
          clienteRazaoSocial: selectedCliente?.nomeRazaoSocial || 'Consumidor Final',
          clienteCpfCnpj: selectedCliente?.cpfCnpj || null,
          formaPagamentoNome: formasPagamento.find((f) => f.id === formaPagamentoId)?.nome || null,
        };
      }

      setCreatedVenda(fullVenda);
      setShowSuccessModal(true);

      toast.success(
        tipo === 'ORCAMENTO'
          ? 'Orçamento criado com sucesso!'
          : tipo === 'PRE_VENDA'
          ? 'Pré-venda registrada com sucesso!'
          : 'Venda realizada com sucesso!'
      );
    } catch {
      toast.error('Erro inesperado ao salvar.');
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="flex-1 flex flex-col pb-12">
      {/* Sticky Top Bar */}
      <div className="sticky top-0 z-40 bg-white/90 dark:bg-[#050811]/90 backdrop-blur-xl border-b border-slate-200/80 dark:border-sky-500/15 px-4 py-3 flex items-center justify-between transition-colors">
        <Link
          href="/mobile/vendas"
          className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white active:scale-95 transition-transform"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Voltar</span>
        </Link>
        <span className="text-sm font-bold text-slate-900 dark:text-white">Nova Venda</span>
        <div className="w-12 text-right">
          <span className="text-[10px] font-mono text-sky-600 dark:text-[#00e5ff] font-bold">
            {itens.length} {itens.length === 1 ? 'item' : 'itens'}
          </span>
        </div>
      </div>

      <div className="px-4 py-4 max-w-md mx-auto w-full space-y-4">
        {loadingInit ? (
          <div className="py-20 flex flex-col items-center justify-center space-y-2 text-slate-400 dark:text-zinc-400">
            <Loader2 className="h-6 w-6 animate-spin text-sky-600 dark:text-[#00e5ff]" />
            <span className="text-xs">Carregando dados...</span>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {/* ─── 1. TIPO DA OPERAÇÃO ─── */}
            <div className="rounded-2xl border border-slate-200/90 dark:border-sky-500/20 bg-white dark:bg-[#0a0f1d] p-3.5 space-y-2 shadow-xs">
              <label className="text-xs font-bold uppercase tracking-wider text-sky-700 dark:text-sky-400 flex items-center gap-1.5">
                <Tag className="h-3.5 w-3.5 text-sky-600 dark:text-[#00e5ff]" />
                Tipo de Registro
              </label>

              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'VENDA', label: 'Venda' },
                    { id: 'PRE_VENDA', label: 'Pré-Venda' },
                    { id: 'ORCAMENTO', label: 'Orçamento' },
                  ] as const
                ).map((t) => {
                  const isSelected = tipo === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setTipo(t.id)}
                      className={cn(
                        'py-2 rounded-xl text-xs font-bold transition-all border text-center cursor-pointer',
                        isSelected
                          ? 'bg-sky-500/10 text-sky-700 border-sky-400 dark:bg-[#00e5ff]/15 dark:text-[#00e5ff] dark:border-[#00e5ff]/50 shadow-xs'
                          : 'bg-slate-50 dark:bg-[#050811] text-slate-600 dark:text-zinc-400 border-slate-200 dark:border-zinc-800'
                      )}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* ─── 2. CLIENTE ─── */}
            <div className="rounded-2xl border border-slate-200/90 dark:border-sky-500/20 bg-white dark:bg-[#0a0f1d] p-3.5 space-y-2.5 shadow-xs relative">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold uppercase tracking-wider text-sky-700 dark:text-sky-400 flex items-center gap-1.5">
                  <User className="h-3.5 w-3.5 text-sky-600 dark:text-[#00e5ff]" />
                  Cliente
                </label>
                {selectedCliente && (
                  <button
                    type="button"
                    onClick={() => {
                      setClienteId('');
                      setClienteSearch('');
                    }}
                    className="text-[11px] text-rose-600 dark:text-rose-400 hover:underline flex items-center gap-0.5"
                  >
                    <X className="h-3 w-3" /> Limpar
                  </button>
                )}
              </div>

              {selectedCliente ? (
                <div className="p-3 rounded-xl bg-sky-50/70 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-500/30 flex items-center justify-between">
                  <div>
                    <span className="font-bold text-xs text-slate-900 dark:text-white block">
                      {selectedCliente.nomeRazaoSocial}
                    </span>
                    {selectedCliente.cpfCnpj && (
                      <span className="text-[10px] text-slate-500 dark:text-zinc-400">
                        Doc: {selectedCliente.cpfCnpj}
                      </span>
                    )}
                  </div>
                  <span className="text-[10px] font-mono font-bold text-sky-700 dark:text-[#00e5ff] bg-white dark:bg-zinc-900 px-2 py-0.5 rounded-md border border-sky-200 dark:border-sky-500/30">
                    #{String(selectedCliente.codigo ?? '').padStart(3, '0')}
                  </span>
                </div>
              ) : (
                <div className="relative">
                  <div className="relative flex items-center">
                    <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 pointer-events-none" />
                    <input
                      type="text"
                      value={clienteSearch}
                      onChange={(e) => {
                        setClienteSearch(e.target.value);
                        setShowClienteList(true);
                      }}
                      onFocus={() => setShowClienteList(true)}
                      placeholder="Buscar cliente (ou deixar Consumidor Final)..."
                      className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2.5 pl-8 pr-3 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:border-sky-500 dark:focus:border-[#00e5ff] focus:outline-none"
                    />
                  </div>

                  {showClienteList && (
                    <div className="absolute top-full left-0 right-0 z-30 mt-1 max-h-48 overflow-y-auto rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-[#0a0f1d] shadow-xl p-1 divide-y divide-slate-100 dark:divide-zinc-800/80">
                      <button
                        type="button"
                        onClick={() => {
                          setClienteId('');
                          setClienteSearch('');
                          setShowClienteList(false);
                        }}
                        className="w-full text-left px-3 py-2 text-xs hover:bg-slate-50 dark:hover:bg-zinc-800 rounded-lg text-slate-600 dark:text-zinc-400 italic"
                      >
                        Consumidor Final (Sem vínculo)
                      </button>
                      {filteredClientes.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            setClienteId(c.id);
                            setClienteSearch('');
                            setShowClienteList(false);
                          }}
                          className="w-full text-left px-3 py-2 text-xs hover:bg-sky-50 dark:hover:bg-sky-950/40 rounded-lg flex items-center justify-between"
                        >
                          <span className="font-semibold text-slate-900 dark:text-white truncate">
                            {c.nomeRazaoSocial}
                          </span>
                          <span className="text-[10px] text-slate-400 shrink-0 ml-2">
                            #{c.codigo}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* ─── 3. ITENS DA VENDA (PRODUTOS) ─── */}
            <div className="rounded-2xl border border-slate-200/90 dark:border-sky-500/20 bg-white dark:bg-[#0a0f1d] p-3.5 space-y-3 shadow-xs">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold uppercase tracking-wider text-sky-700 dark:text-sky-400 flex items-center gap-1.5">
                  <Package className="h-3.5 w-3.5 text-sky-600 dark:text-[#00e5ff]" />
                  Produtos & Itens
                </label>
                <span className="text-xs font-extrabold text-sky-700 dark:text-[#00e5ff]">
                  Subtotal: {formatCurrency(subtotal)}
                </span>
              </div>

              {/* Product search & add bar */}
              <div className="relative">
                <div className="relative flex items-center">
                  <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 pointer-events-none" />
                  <input
                    type="text"
                    value={produtoSearch}
                    onChange={(e) => {
                      setProdutoSearch(e.target.value);
                      setShowProdutoList(true);
                    }}
                    onFocus={() => setShowProdutoList(true)}
                    placeholder="Adicionar produto por nome ou código..."
                    className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2.5 pl-8 pr-3 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:border-sky-500 dark:focus:border-[#00e5ff] focus:outline-none"
                  />
                </div>

                {showProdutoList && (
                  <div className="absolute top-full left-0 right-0 z-30 mt-1 max-h-56 overflow-y-auto rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-[#0a0f1d] shadow-xl p-1 divide-y divide-slate-100 dark:divide-zinc-800/80">
                    {filteredProdutos.length === 0 ? (
                      <p className="p-3 text-xs text-center text-slate-400">Nenhum produto encontrado.</p>
                    ) : (
                      filteredProdutos.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => handleAddProduct(p)}
                          className="w-full text-left px-3 py-2.5 text-xs hover:bg-sky-50 dark:hover:bg-sky-950/40 rounded-lg flex items-center justify-between"
                        >
                          <div>
                            <span className="font-semibold text-slate-900 dark:text-white block">
                              {p.descricao}
                            </span>
                            <span className="text-[10px] text-slate-400">
                              #{p.codigo} • Est: {parseFloat(String(p.estoqueAtual || '0')).toFixed(0)} {p.unidadeMedida}
                            </span>
                          </div>
                          <span className="font-bold text-sky-700 dark:text-[#00e5ff] shrink-0 ml-2">
                            {formatCurrency(parseFloat(String(p.precoVenda || '0')))}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>

              {/* Items List */}
              {itens.length === 0 ? (
                <div className="py-6 rounded-xl border border-dashed border-slate-200 dark:border-zinc-800 text-center text-slate-400 dark:text-zinc-500 space-y-1">
                  <Package className="h-6 w-6 mx-auto opacity-40" />
                  <p className="text-xs">Nenhum produto inserido.</p>
                  <p className="text-[10px]">Utilize o campo acima para buscar e adicionar itens.</p>
                </div>
              ) : (
                <div className="space-y-2 pt-1">
                  {itens.map((item, index) => {
                    const price = parseFloat(String(item.precoUnitario)) || 0;
                    const itemTotal = calcItemTotal(item);

                    return (
                      <div
                        key={item.produtoId || index}
                        className="p-3 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/60 dark:bg-[#050811] space-y-2 text-xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex-1 min-w-0">
                            <span className="font-bold text-slate-900 dark:text-white block truncate">
                              {item.produtoDescricao}
                            </span>
                            <span className="text-[10px] text-slate-400">
                              {formatCurrency(price)} / {item.produtoUnidade}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleRemoveItem(index)}
                            className="p-1 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/10 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        {/* Quantity Stepper & Item Total */}
                        <div className="flex items-center justify-between pt-1 border-t border-slate-200/60 dark:border-zinc-800/60">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleQtyChange(index, -1)}
                              className="h-7 w-7 rounded-lg bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 flex items-center justify-center text-slate-700 dark:text-zinc-300 active:scale-95"
                            >
                              <Minus className="h-3 w-3" />
                            </button>

                            <input
                              type="number"
                              min="0.01"
                              step="any"
                              value={item.quantidade}
                              onChange={(e) => handleDirectQtyChange(index, e.target.value)}
                              className="w-12 h-7 text-center rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 font-bold text-xs text-slate-900 dark:text-white"
                            />

                            <button
                              type="button"
                              onClick={() => handleQtyChange(index, 1)}
                              className="h-7 w-7 rounded-lg bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 flex items-center justify-center text-slate-700 dark:text-zinc-300 active:scale-95"
                            >
                              <Plus className="h-3 w-3" />
                            </button>
                          </div>

                          <div className="text-right">
                            <span className="font-extrabold text-slate-900 dark:text-white text-xs">
                              {formatCurrency(itemTotal)}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* ─── 4. FORMA DE PAGAMENTO & CONDIÇÃO ─── */}
            <div className="rounded-2xl border border-slate-200/90 dark:border-sky-500/20 bg-white dark:bg-[#0a0f1d] p-3.5 space-y-3 shadow-xs">
              <label className="text-xs font-bold uppercase tracking-wider text-sky-700 dark:text-sky-400 flex items-center gap-1.5">
                <CreditCard className="h-3.5 w-3.5 text-sky-600 dark:text-[#00e5ff]" />
                Pagamento
              </label>

              <div className="grid grid-cols-1 gap-2.5">
                <div className="space-y-1">
                  <span className="text-[11px] font-semibold text-slate-600 dark:text-zinc-400">Forma</span>
                  <select
                    value={formaPagamentoId}
                    onChange={(e) => setFormaPagamentoId(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2.5 px-3 text-xs text-slate-900 dark:text-white focus:border-sky-500 dark:focus:border-[#00e5ff] focus:outline-none"
                  >
                    {formasPagamento.map((fp) => (
                      <option key={fp.id} value={fp.id} className="bg-white dark:bg-[#0a0f1d]">
                        {fp.nome}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <span className="text-[11px] font-semibold text-slate-600 dark:text-zinc-400">Condição</span>
                  <input
                    type="text"
                    value={condicaoPagamento}
                    onChange={(e) => setCondicaoPagamento(e.target.value)}
                    placeholder="Ex: À vista, 30 dias, 3x..."
                    className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2 px-3 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:border-sky-500 dark:focus:border-[#00e5ff] focus:outline-none"
                  />
                </div>
              </div>
            </div>

            {/* ─── 5. DESCONTO & CAMPOS ADICIONAIS (Colapsável) ─── */}
            <div className="rounded-2xl border border-slate-200/90 dark:border-sky-500/20 bg-white dark:bg-[#0a0f1d] overflow-hidden shadow-xs">
              <button
                type="button"
                onClick={() => setShowAdvanced(!showAdvanced)}
                className="w-full p-3.5 flex items-center justify-between text-xs font-bold text-slate-700 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-800/50 transition-colors"
              >
                <span className="flex items-center gap-1.5">
                  <DollarSign className="h-3.5 w-3.5 text-sky-600 dark:text-[#00e5ff]" />
                  Descontos, Frete & Observações
                </span>
                {showAdvanced ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </button>

              {showAdvanced && (
                <div className="p-3.5 pt-0 space-y-3 border-t border-slate-100 dark:border-zinc-800/80 mt-1">
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <span className="text-[11px] font-semibold text-slate-600 dark:text-zinc-400">
                        Desconto (R$)
                      </span>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={descontoValor}
                        onChange={(e) => handleDescontoValorChange(e.target.value)}
                        placeholder="0,00"
                        className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2 px-3 text-xs text-slate-900 dark:text-white focus:outline-none"
                      />
                    </div>

                    <div className="space-y-1">
                      <span className="text-[11px] font-semibold text-slate-600 dark:text-zinc-400">
                        Desconto (%)
                      </span>
                      <input
                        type="number"
                        min="0"
                        max="100"
                        step="0.01"
                        value={descontoPercentual}
                        onChange={(e) => handleDescontoPercentualChange(e.target.value)}
                        placeholder="0%"
                        className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2 px-3 text-xs text-slate-900 dark:text-white focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <span className="text-[11px] font-semibold text-slate-600 dark:text-zinc-400">
                        Acréscimo (R$)
                      </span>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={acrescimo}
                        onChange={(e) => setAcrescimo(e.target.value)}
                        placeholder="0,00"
                        className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2 px-3 text-xs text-slate-900 dark:text-white focus:outline-none"
                      />
                    </div>

                    <div className="space-y-1">
                      <span className="text-[11px] font-semibold text-slate-600 dark:text-zinc-400">
                        Frete (R$)
                      </span>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={valorFrete}
                        onChange={(e) => setValorFrete(e.target.value)}
                        placeholder="0,00"
                        className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] py-2 px-3 text-xs text-slate-900 dark:text-white focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <span className="text-[11px] font-semibold text-slate-600 dark:text-zinc-400">
                      Observações da Venda
                    </span>
                    <textarea
                      rows={2}
                      value={observacoes}
                      onChange={(e) => setObservacoes(e.target.value)}
                      placeholder="Observações internas ou para o cliente..."
                      className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] p-2.5 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* ─── 6. RESUMO TOTAL & BOTÃO FINALIZAR ─── */}
            <div className="rounded-2xl border border-slate-200/90 dark:border-sky-500/30 bg-slate-900 text-white p-4 space-y-3 shadow-lg">
              <div className="space-y-1.5 text-xs text-slate-300">
                <div className="flex justify-between">
                  <span>Subtotal:</span>
                  <span className="font-semibold">{formatCurrency(subtotal)}</span>
                </div>
                {descValGeral > 0 && (
                  <div className="flex justify-between text-rose-400">
                    <span>Desconto:</span>
                    <span>- {formatCurrency(descValGeral)}</span>
                  </div>
                )}
                {(acrescimoVal > 0 || freteVal > 0) && (
                  <div className="flex justify-between text-emerald-400">
                    <span>Acréscimo + Frete:</span>
                    <span>+ {formatCurrency(acrescimoVal + freteVal)}</span>
                  </div>
                )}
                <div className="pt-2 border-t border-slate-800 flex justify-between items-baseline">
                  <span className="text-sm font-bold uppercase tracking-wider text-slate-400">Total Final:</span>
                  <span className="text-2xl font-black text-[#00e5ff] drop-shadow-[0_0_12px_rgba(0,229,255,0.4)]">
                    {formatCurrency(valorTotal)}
                  </span>
                </div>
              </div>

              <button
                type="submit"
                disabled={isSubmitting || itens.length === 0}
                className="w-full flex h-12 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#00e5ff] via-[#38bdf8] to-[#0284c7] font-bold text-black text-sm shadow-[0_0_20px_rgba(0,229,255,0.35)] active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none cursor-pointer transition-transform"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin text-black" />
                    <span>Processando Registro...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-4 w-4 stroke-[2.5]" />
                    <span>
                      {tipo === 'ORCAMENTO'
                        ? 'Salvar Orçamento'
                        : tipo === 'PRE_VENDA'
                        ? 'Registrar Pré-Venda'
                        : 'Finalizar Venda'}
                    </span>
                  </>
                )}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* ─── MODAL DE SUCESSO & IMPRESSÃO DE RECIBO ─── */}
      {showSuccessModal && createdVenda && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-md p-0 sm:p-4 animate-in fade-in duration-200">
          <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl border border-slate-200/90 dark:border-sky-500/40 bg-white dark:bg-[#0a0f1d] text-slate-900 dark:text-white p-5 pb-[max(env(safe-area-inset-bottom),24px)] shadow-2xl space-y-4 animate-in slide-in-from-bottom duration-300">
            {/* Header com ícone de Sucesso */}
            <div className="text-center space-y-2 pt-2">
              <div className="mx-auto h-14 w-14 rounded-full bg-emerald-50 dark:bg-emerald-500/20 border border-emerald-300 dark:border-emerald-500/40 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shadow-[0_0_20px_rgba(16,185,129,0.3)]">
                <CheckCircle2 className="h-8 w-8 stroke-[2.5]" />
              </div>

              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                  {createdVenda.tipo === 'ORCAMENTO'
                    ? 'Orçamento Registrado'
                    : createdVenda.tipo === 'PRE_VENDA'
                    ? 'Pré-venda Concluída'
                    : 'Venda Concluída com Sucesso!'}
                </span>
                <h2 className="text-lg font-black tracking-tight text-slate-900 dark:text-white mt-0.5">
                  #{String(createdVenda.numero ?? '').padStart(4, '0')}
                </h2>
              </div>
            </div>

            {/* Card com Detalhes da Venda */}
            <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#050811] border border-slate-200 dark:border-zinc-800 space-y-2 text-xs">
              <div className="flex justify-between items-center text-slate-600 dark:text-zinc-300">
                <span>Cliente:</span>
                <span className="font-bold text-slate-900 dark:text-white truncate max-w-[180px]">
                  {createdVenda.clienteRazaoSocial || createdVenda.clienteNome || 'Consumidor Final'}
                </span>
              </div>

              <div className="flex justify-between items-center text-slate-600 dark:text-zinc-300">
                <span>Itens:</span>
                <span className="font-semibold text-slate-900 dark:text-white">
                  {createdVenda.itens?.length || 0} produtos
                </span>
              </div>

              {createdVenda.formaPagamentoNome && (
                <div className="flex justify-between items-center text-slate-600 dark:text-zinc-300">
                  <span>Pagamento:</span>
                  <span className="font-semibold text-slate-900 dark:text-white">
                    {createdVenda.formaPagamentoNome}
                  </span>
                </div>
              )}

              <div className="pt-2 border-t border-slate-200 dark:border-zinc-800 flex justify-between items-baseline font-bold">
                <span className="text-xs text-slate-500 dark:text-zinc-400">Total:</span>
                <span className="text-base text-slate-900 dark:text-[#00e5ff]">
                  {formatCurrency(parseFloat(String(createdVenda.valorTotal || '0')))}
                </span>
              </div>
            </div>

            {/* Ações de Impressão e Navegação */}
            <div className="space-y-2.5 pt-1">
              {/* Botão de Destaque: IMPRIMIR RECIBO PDF */}
              <button
                type="button"
                onClick={() => generateVendaPdf(createdVenda)}
                className="w-full flex h-12 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#00e5ff] via-[#38bdf8] to-[#0284c7] font-bold text-black text-sm shadow-[0_0_20px_rgba(0,229,255,0.4)] active:scale-95 transition-all cursor-pointer"
              >
                <Printer className="h-4 w-4 stroke-[2.5]" />
                <span>Imprimir Recibo de Venda</span>
              </button>

              <div className="grid grid-cols-2 gap-2">
                {/* Botão Nova Venda */}
                <button
                  type="button"
                  onClick={handleResetForm}
                  className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-slate-100 dark:bg-zinc-800 text-slate-800 dark:text-zinc-200 hover:bg-slate-200 dark:hover:bg-zinc-700 text-xs font-semibold active:scale-95 transition-all cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Nova Venda</span>
                </button>

                {/* Botão Ver Lista */}
                <button
                  type="button"
                  onClick={() => router.push('/mobile/vendas')}
                  className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-[#0a0f1d] text-slate-800 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 text-xs font-semibold active:scale-95 transition-all cursor-pointer"
                >
                  <List className="h-3.5 w-3.5" />
                  <span>Ver Vendas</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function MobileNovaVendaPage() {
  return (
    <Suspense
      fallback={
        <div className="flex-1 flex flex-col items-center justify-center py-20 text-slate-400">
          <Loader2 className="h-6 w-6 animate-spin text-sky-600 dark:text-[#00e5ff]" />
          <span className="text-xs mt-2">Carregando formulário...</span>
        </div>
      }
    >
      <MobileNovaVendaContent />
    </Suspense>
  );
}

