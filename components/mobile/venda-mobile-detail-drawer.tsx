'use client';

import { useState, useEffect, useMemo } from 'react';
import {
  X,
  Clock,
  User,
  Building,
  Phone,
  MessageSquare,
  CheckCircle2,
  FileCheck,
  XCircle,
  FileText,
  Loader2,
  Package,
  Printer,
  Tag,
  CreditCard,
  AlertTriangle,
  Plus,
  Minus,
  Trash2,
  Search,
  Save,
  DollarSign,
  Percent,
  Edit2,
} from 'lucide-react';
import type {
  VendaRow,
  VendaComItens,
  StatusVenda,
  VendaItemFormData,
  ProdutoOption,
} from '@/components/vendas/types';
import {
  getVendaByIdAction,
  updateStatusVendaAction,
  updateVendaAction,
  getProdutosForSelectAction,
  getFormasPagamentoForSelectAction,
} from '@/app/actions/vendas';
import { generateVendaPdf } from '@/lib/utils/venda-pdf';
import { toast } from 'sonner';
import { cn } from '@/lib/utils/cn';

interface VendaMobileDetailDrawerProps {
  venda: VendaRow | null;
  isOpen: boolean;
  onClose: () => void;
  onStatusUpdated?: () => void;
}

export function VendaMobileDetailDrawer({
  venda,
  isOpen,
  onClose,
  onStatusUpdated,
}: VendaMobileDetailDrawerProps) {
  // Loading states
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [loadingSave, setLoadingSave] = useState(false);
  const [loadingSelects, setLoadingSelects] = useState(false);

  // Venda data
  const [vendaFull, setVendaFull] = useState<VendaComItens | null>(null);

  // Modals
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [motivoCancelamento, setMotivoCancelamento] = useState('');
  const [showProductModal, setShowProductModal] = useState(false);

  // Select Options (loaded when in draft mode)
  const [produtos, setProdutos] = useState<ProdutoOption[]>([]);
  const [formasPagamento, setFormasPagamento] = useState<{ id: string; nome: string }[]>([]);
  const [produtoSearch, setProdutoSearch] = useState('');

  // Editable Form State (for RASCUNHO)
  const [itens, setItens] = useState<VendaItemFormData[]>([]);
  const [formaPagamentoId, setFormaPagamentoId] = useState('');
  const [condicaoPagamento, setCondicaoPagamento] = useState('À vista');
  const [descontoValor, setDescontoValor] = useState('0');
  const [descontoPercentual, setDescontoPercentual] = useState('0');
  const [acrescimo, setAcrescimo] = useState('0');
  const [valorFrete, setValorFrete] = useState('0');
  const [observacoes, setObservacoes] = useState('');
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);

  const isDraft = venda?.status === 'RASCUNHO';

  // Load selects once if in draft mode
  useEffect(() => {
    if (isOpen && isDraft && produtos.length === 0) {
      setLoadingSelects(true);
      Promise.all([getProdutosForSelectAction(), getFormasPagamentoForSelectAction()])
        .then(([prodRes, fpRes]) => {
          if (prodRes.success && prodRes.data) setProdutos(prodRes.data);
          if (fpRes.success && fpRes.data) setFormasPagamento(fpRes.data);
        })
        .catch(() => {
          // Silent fallback
        })
        .finally(() => {
          setLoadingSelects(false);
        });
    }
  }, [isOpen, isDraft, produtos.length]);

  // Load sale details
  useEffect(() => {
    if (isOpen && venda?.id) {
      setLoadingDetails(true);
      getVendaByIdAction(venda.id)
        .then((res) => {
          if (res.success && res.data) {
            const data = res.data;
            setVendaFull(data);

            // Populate draft state
            const mappedItens: VendaItemFormData[] = (data.itens || []).map((it) => ({
              produtoId: it.produtoId,
              produtoDescricao: it.produtoDescricao,
              produtoUnidade: it.produtoUnidade || 'UND',
              quantidade: String(it.quantidade || '1'),
              precoUnitario: String(it.precoUnitario || '0'),
              descontoItemPercentual: String(it.descontoItemPercentual || '0'),
              descontoItemValor: String(it.descontoItemValor || '0'),
              valorTotalItem: String(it.valorTotalItem || '0'),
              observacoes: it.observacoes || '',
            }));

            setItens(mappedItens);
            setFormaPagamentoId(data.formaPagamentoId || '');
            setCondicaoPagamento(data.condicaoPagamento || 'À vista');
            setDescontoValor(String(data.descontoValor || '0'));
            setDescontoPercentual(String(data.descontoPercentual || '0'));
            setAcrescimo(String(data.acrescimo || '0'));
            setValorFrete(String(data.valorFrete || '0'));
            setObservacoes(data.observacoes || '');
            setHasUnsavedChanges(false);
          } else {
            toast.error(res.error || 'Erro ao carregar detalhes da venda.');
          }
        })
        .catch(() => {
          toast.error('Erro ao consultar venda.');
        })
        .finally(() => {
          setLoadingDetails(false);
        });
    } else {
      setVendaFull(null);
      setShowCancelModal(false);
      setShowProductModal(false);
      setMotivoCancelamento('');
      setHasUnsavedChanges(false);
    }
  }, [isOpen, venda?.id]);

  // Calculations for items and totals
  const calcItemTotal = (item: VendaItemFormData): number => {
    const qty = parseFloat(String(item.quantidade)) || 0;
    const price = parseFloat(String(item.precoUnitario)) || 0;
    const descPct = parseFloat(String(item.descontoItemPercentual)) || 0;
    let descVal = parseFloat(String(item.descontoItemValor)) || 0;
    const bruto = qty * price;
    if (descPct > 0) descVal = bruto * (descPct / 100);
    return Math.max(0, bruto - descVal);
  };

  const currentSubtotal = useMemo(() => {
    if (!isDraft) return parseFloat(String(vendaFull?.subtotal || venda?.subtotal || venda?.valorTotal || '0'));
    return itens.reduce((acc, item) => acc + calcItemTotal(item), 0);
  }, [isDraft, itens, vendaFull, venda]);

  const currentTotal = useMemo(() => {
    if (!isDraft) return parseFloat(String(vendaFull?.valorTotal || venda?.valorTotal || '0'));
    const desc = parseFloat(descontoValor) || 0;
    const acr = parseFloat(acrescimo) || 0;
    const frete = parseFloat(valorFrete) || 0;
    return Math.max(0, currentSubtotal - desc + acr + frete);
  }, [isDraft, currentSubtotal, descontoValor, acrescimo, valorFrete, vendaFull, venda]);

  // Discount sync
  const handleDescontoValorChange = (value: string) => {
    setDescontoValor(value);
    setHasUnsavedChanges(true);
    const val = parseFloat(value) || 0;
    if (currentSubtotal > 0 && value.trim() !== '') {
      const pct = (val / currentSubtotal) * 100;
      const roundedPct = Math.round(pct * 100) / 100;
      setDescontoPercentual(val === 0 && value === '0' ? '0' : roundedPct.toString());
    } else if (value.trim() === '') {
      setDescontoPercentual('');
    } else {
      setDescontoPercentual('0');
    }
  };

  // Add product to draft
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

    setHasUnsavedChanges(true);
    setShowProductModal(false);
    setProdutoSearch('');
  }

  // Adjust item quantity
  function handleQtyChange(index: number, delta: number) {
    const updated = [...itens];
    const current = parseFloat(String(updated[index].quantidade)) || 0;
    const next = Math.max(1, current + delta);
    updated[index].quantidade = next.toString();
    setItens(updated);
    setHasUnsavedChanges(true);
  }

  function handleDirectQtyChange(index: number, val: string) {
    const updated = [...itens];
    updated[index].quantidade = val;
    setItens(updated);
    setHasUnsavedChanges(true);
  }

  // Remove item
  function handleRemoveItem(index: number) {
    const itemToRemove = itens[index];
    setItens((prev) => prev.filter((_, i) => i !== index));
    setHasUnsavedChanges(true);
    toast.info(`"${itemToRemove?.produtoDescricao}" removido.`);
  }

  // Save changes to database
  async function handleSaveChanges(): Promise<boolean> {
    if (!venda) return false;
    if (itens.length === 0) {
      toast.error('Adicione pelo menos um item à venda antes de salvar.');
      return false;
    }

    setLoadingSave(true);
    try {
      const res = await updateVendaAction(venda.id, {
        tipo: venda.tipo,
        clienteId: vendaFull?.clienteId || venda.clienteId || undefined,
        clienteNome: vendaFull?.clienteNome || venda.clienteNome || undefined,
        dataEmissao: vendaFull?.dataEmissao ? new Date(vendaFull.dataEmissao).toISOString() : undefined,
        dataValidade: vendaFull?.dataValidade
          ? new Date(vendaFull.dataValidade).toISOString().split('T')[0]
          : undefined,
        formaPagamentoId: formaPagamentoId || undefined,
        condicaoPagamento: condicaoPagamento || undefined,
        descontoPercentual: descontoPercentual || '0',
        descontoValor: descontoValor || '0',
        acrescimo: acrescimo || '0',
        valorFrete: valorFrete || '0',
        observacoes: observacoes || undefined,
        itens: itens,
      });

      if (!res.success) {
        toast.error(res.error || 'Erro ao salvar alterações da venda.');
        return false;
      }

      toast.success('Venda atualizada com sucesso!');
      setHasUnsavedChanges(false);

      // Refresh data
      const refreshRes = await getVendaByIdAction(venda.id);
      if (refreshRes.success && refreshRes.data) {
        setVendaFull(refreshRes.data);
      }
      onStatusUpdated?.();
      return true;
    } catch (err: any) {
      toast.error(err?.message || 'Erro inesperado ao salvar.');
      return false;
    } finally {
      setLoadingSave(false);
    }
  }

  // Status Change
  async function handleStatusChange(novoStatus: StatusVenda, motivo?: string) {
    if (!venda) return;

    // Se houver mudanças pendentes no rascunho, salvar antes de mudar status
    if (isDraft && hasUnsavedChanges) {
      const saved = await handleSaveChanges();
      if (!saved) return;
    }

    setLoadingStatus(true);
    try {
      const res = await updateStatusVendaAction(venda.id, novoStatus, motivo);
      if (!res.success) {
        toast.error(res.error || 'Erro ao alterar status da venda.');
      } else {
        toast.success(`Status da venda alterado para ${novoStatus}!`);
        setShowCancelModal(false);
        setMotivoCancelamento('');
        onStatusUpdated?.();
        onClose();
      }
    } catch (err: any) {
      toast.error(err?.message || 'Erro inesperado.');
    } finally {
      setLoadingStatus(false);
    }
  }

  function handlePrintPdf() {
    if (!vendaFull) {
      toast.error('Carregando dados da venda para o PDF...');
      return;
    }
    generateVendaPdf(vendaFull);
  }

  const formatCurrency = (val: string | number | null | undefined) => {
    const num = parseFloat(String(val || '0'));
    return num.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  };

  const dataEmissaoStr = venda?.dataEmissao
    ? new Date(venda.dataEmissao).toLocaleDateString('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—';

  const clientPhone = vendaFull?.clienteCelular || vendaFull?.clienteTelefone;
  const whatsappPhone = clientPhone?.replace(/\D/g, '');

  // Filter products for the modal
  const filteredProdutos = useMemo(() => {
    if (!produtoSearch.trim()) return produtos.slice(0, 20);
    const q = produtoSearch.toLowerCase();
    return produtos
      .filter(
        (p) =>
          p.descricao.toLowerCase().includes(q) ||
          String(p.codigo || '').includes(q)
      )
      .slice(0, 25);
  }, [produtos, produtoSearch]);

  if (!isOpen || !venda) return null;

  return (
    <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-black/70 dark:bg-black/80 backdrop-blur-sm transition-opacity p-0 sm:p-4">
      {/* Container Principal do Drawer (Bottom Sheet) */}
      <div className="relative w-full max-w-md max-h-[92dvh] flex flex-col rounded-t-3xl sm:rounded-3xl border border-slate-200/90 dark:border-sky-500/30 bg-white dark:bg-[#0a0f1d] text-slate-900 dark:text-white shadow-2xl overflow-hidden animate-in slide-in-from-bottom duration-300">
        
        {/* Handle de arrasto no topo */}
        <div className="w-full flex justify-center pt-3 pb-1">
          <div className="h-1.5 w-12 rounded-full bg-slate-300 dark:bg-zinc-700" />
        </div>

        {/* Drawer Header */}
        <div className="px-5 pt-2 pb-3.5 flex items-center justify-between border-b border-slate-200/80 dark:border-zinc-800">
          <div className="flex items-center gap-2.5">
            <span className="font-mono text-sm font-bold text-sky-700 dark:text-[#00e5ff] bg-sky-50 dark:bg-sky-950/80 border border-sky-200 dark:border-sky-500/40 px-2.5 py-1 rounded-xl">
              #{String(venda.numero ?? '').padStart(4, '0')}
            </span>
            <div className="flex flex-col">
              <span className="text-xs font-semibold uppercase tracking-wider text-sky-700 dark:text-sky-300">
                {venda.tipo === 'ORCAMENTO' ? 'Orçamento' : venda.tipo === 'PRE_VENDA' ? 'Pré-venda' : 'Venda'}
              </span>
              {isDraft && (
                <span className="text-[10px] text-amber-600 dark:text-amber-400 font-medium flex items-center gap-1">
                  <Edit2 className="h-2.5 w-2.5" /> Modo de Edição Ativo
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handlePrintPdf}
              disabled={loadingDetails || !vendaFull}
              className="flex h-8 px-2.5 items-center gap-1.5 rounded-xl bg-sky-50 dark:bg-sky-500/15 border border-sky-200 dark:border-sky-500/30 text-sky-700 dark:text-[#00e5ff] text-xs font-bold active:scale-95 transition-all disabled:opacity-50 cursor-pointer shadow-xs"
              title="Imprimir comprovante PDF"
            >
              <Printer className="h-3.5 w-3.5" />
              <span>PDF</span>
            </button>

            <button
              onClick={onClose}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-slate-100 dark:bg-zinc-800/80 text-slate-500 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200 dark:hover:bg-zinc-700 transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Drawer Body com Scroll */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          
          {/* Banner de Aviso de Alterações Pendentes */}
          {isDraft && hasUnsavedChanges && (
            <div className="flex items-center justify-between p-3 rounded-2xl bg-amber-500/15 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-xs animate-in fade-in">
              <span className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
                Alterações não salvas
              </span>
              <button
                type="button"
                disabled={loadingSave}
                onClick={handleSaveChanges}
                className="px-3 py-1 bg-amber-500 hover:bg-amber-600 text-black font-bold text-xs rounded-xl shadow-xs active:scale-95 transition-all disabled:opacity-50 flex items-center gap-1 cursor-pointer"
              >
                {loadingSave ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
                <span>Salvar</span>
              </button>
            </div>
          )}

          {/* Status & Valor Header Banner */}
          <div className="rounded-2xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] p-4 flex items-center justify-between">
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-400 dark:text-zinc-400 block">
                Valor Total {isDraft && '(Atualizado)'}
              </span>
              <span className="text-xl font-extrabold text-slate-900 dark:text-[#00e5ff]">
                {formatCurrency(currentTotal)}
              </span>
            </div>

            <div className="text-right">
              <span className="text-[10px] uppercase font-bold text-slate-400 dark:text-zinc-400 block mb-0.5">
                Status
              </span>
              <span className={cn(
                "inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1 rounded-full border",
                isDraft
                  ? "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300 border-amber-200 dark:border-amber-500/30"
                  : "bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-300 border border-sky-200 dark:border-sky-500/30"
              )}>
                {venda.status}
              </span>
            </div>
          </div>

          {/* Dados do Cliente */}
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#050811] border border-slate-200 dark:border-zinc-800/80 space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-bold text-sky-700 dark:text-sky-300">
              <Building className="h-4 w-4 text-sky-600 dark:text-[#00e5ff]" />
              <span>Cliente & Contato</span>
            </div>

            <div className="text-xs space-y-1 text-slate-700 dark:text-zinc-300 pl-1">
              <p className="font-bold text-sm text-slate-900 dark:text-white">
                {venda.clienteNome || 'Consumidor Final'}
              </p>
              {vendaFull?.clienteCpfCnpj && (
                <p className="text-slate-500 dark:text-zinc-400 text-[11px]">
                  CPF/CNPJ: <span className="text-slate-700 dark:text-zinc-200">{vendaFull.clienteCpfCnpj}</span>
                </p>
              )}
              {clientPhone && (
                <p className="text-slate-500 dark:text-zinc-400 text-[11px]">
                  Telefone: <span className="text-slate-700 dark:text-zinc-200">{clientPhone}</span>
                </p>
              )}
            </div>

            {/* Ações de Comunicação */}
            {whatsappPhone && (
              <div className="pt-2 flex gap-2 border-t border-slate-200 dark:border-zinc-800/80">
                <a
                  href={`https://wa.me/55${whatsappPhone}?text=Ol%C3%A1%2C%20estou%20entrando%20em%20contato%20sobre%20a%20Venda%20%23${venda.numero}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/20 dark:border-emerald-500/40 dark:text-emerald-300 text-xs font-bold active:scale-95 transition-all shadow-xs"
                >
                  <MessageSquare className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  <span>WhatsApp</span>
                </a>

                <a
                  href={`tel:${whatsappPhone}`}
                  className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl bg-sky-50 border border-sky-200 text-sky-700 hover:bg-sky-100 dark:bg-sky-500/20 dark:border-sky-500/40 dark:text-sky-300 text-xs font-bold active:scale-95 transition-all shadow-xs"
                >
                  <Phone className="h-4 w-4 text-sky-600 dark:text-sky-400" />
                  <span>Ligar</span>
                </a>
              </div>
            )}
          </div>

          {/* Itens da Venda */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400 flex items-center gap-1.5">
                <Package className="h-3.5 w-3.5 text-sky-600 dark:text-[#00e5ff]" />
                Itens da Venda ({isDraft ? itens.length : (vendaFull?.itens.length ?? venda.itensCount ?? 0)})
              </h3>

              {/* Botão Adicionar Item no Rascunho */}
              {isDraft && (
                <button
                  type="button"
                  onClick={() => setShowProductModal(true)}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-xl bg-sky-50 dark:bg-sky-500/20 border border-sky-200 dark:border-sky-500/40 text-sky-700 dark:text-[#00e5ff] text-xs font-bold hover:bg-sky-100 dark:hover:bg-sky-500/30 active:scale-95 transition-all cursor-pointer shadow-xs"
                >
                  <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
                  <span>Adicionar Item</span>
                </button>
              )}
            </div>

            {loadingDetails ? (
              <div className="py-6 flex flex-col items-center justify-center text-slate-400 dark:text-zinc-400 space-y-2">
                <Loader2 className="h-5 w-5 animate-spin text-sky-600 dark:text-[#00e5ff]" />
                <span className="text-xs">Carregando itens...</span>
              </div>
            ) : isDraft ? (
              /* Lista de itens no modo Rascunho (Com edição de quantidade e remoção) */
              itens.length > 0 ? (
                <div className="space-y-2.5">
                  {itens.map((item, index) => {
                    const qtd = parseFloat(String(item.quantidade || '0'));
                    const preco = parseFloat(String(item.precoUnitario || '0'));
                    const total = calcItemTotal(item);

                    return (
                      <div
                        key={item.produtoId || index}
                        className="p-3 rounded-2xl border border-slate-200 dark:border-zinc-800/90 bg-slate-50/80 dark:bg-[#050811] space-y-2.5 text-xs transition-all shadow-xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex-1 pr-2">
                            <span className="font-semibold text-slate-900 dark:text-white block leading-snug">
                              {item.produtoDescricao}
                            </span>
                            <span className="text-[10px] text-slate-400 dark:text-zinc-400">
                              Un: {item.produtoUnidade || 'UND'} • {formatCurrency(preco)} un.
                            </span>
                          </div>
                          
                          <div className="text-right shrink-0">
                            <span className="font-extrabold text-sm text-slate-900 dark:text-[#00e5ff] block">
                              {formatCurrency(total)}
                            </span>
                            {item.descontoItemValor && parseFloat(String(item.descontoItemValor)) > 0 && (
                              <span className="text-[10px] text-rose-600 dark:text-rose-400 block font-medium">
                                -{formatCurrency(item.descontoItemValor)}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Controles de Quantidade e Remoção */}
                        <div className="flex items-center justify-between pt-2 border-t border-slate-200/70 dark:border-zinc-800/70">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[11px] text-slate-500 dark:text-zinc-400 font-medium">
                              Qtd:
                            </span>
                            <div className="flex items-center rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-0.5">
                              <button
                                type="button"
                                onClick={() => handleQtyChange(index, -1)}
                                className="h-6 w-6 rounded-lg flex items-center justify-center text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800 active:scale-90"
                              >
                                <Minus className="h-3 w-3" />
                              </button>
                              <input
                                type="number"
                                min="1"
                                step="any"
                                value={item.quantidade}
                                onChange={(e) => handleDirectQtyChange(index, e.target.value)}
                                className="w-12 text-center text-xs font-bold bg-transparent text-slate-900 dark:text-white focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => handleQtyChange(index, 1)}
                                className="h-6 w-6 rounded-lg flex items-center justify-center text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800 active:scale-90"
                              >
                                <Plus className="h-3 w-3" />
                              </button>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleRemoveItem(index)}
                            className="flex items-center gap-1 px-2.5 py-1.5 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 rounded-xl transition-colors active:scale-95 cursor-pointer"
                            title="Remover item"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span className="text-[11px] font-semibold">Excluir</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="p-6 text-center rounded-2xl border border-dashed border-slate-300 dark:border-zinc-800 bg-slate-50/50 dark:bg-[#050811] space-y-2">
                  <Package className="h-8 w-8 text-slate-300 dark:text-zinc-600 mx-auto" />
                  <p className="text-xs text-slate-500 dark:text-zinc-400">
                    Nenhum item adicionado a este rascunho.
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowProductModal(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-sky-500 text-white font-bold text-xs shadow-sm hover:bg-sky-600 active:scale-95 transition-all cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
                    <span>Adicionar Primeiro Item</span>
                  </button>
                </div>
              )
            ) : (
              /* Modo somente leitura (Quando não é rascunho) */
              vendaFull?.itens && vendaFull.itens.length > 0 ? (
                <div className="space-y-2">
                  {vendaFull.itens.map((item, index) => {
                    const qtd = parseFloat(String(item.quantidade || '0'));
                    const preco = parseFloat(String(item.precoUnitario || '0'));
                    const total = parseFloat(String(item.valorTotalItem || '0'));

                    return (
                      <div
                        key={item.id || index}
                        className="p-3 rounded-xl border border-slate-200 dark:border-zinc-800/90 bg-slate-50/60 dark:bg-[#050811] space-y-1.5 text-xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <span className="font-semibold text-slate-900 dark:text-white block">
                              {item.produtoDescricao}
                            </span>
                            <span className="text-[10px] text-slate-400 dark:text-zinc-400">
                              Un: {item.produtoUnidade || 'UND'}
                            </span>
                          </div>
                          <span className="font-bold text-slate-900 dark:text-white shrink-0">
                            {formatCurrency(total)}
                          </span>
                        </div>

                        <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-zinc-400 pt-1 border-t border-slate-200/60 dark:border-zinc-800/60">
                          <span>
                            {qtd} x {formatCurrency(preco)}
                          </span>
                          {item.descontoItemValor && parseFloat(String(item.descontoItemValor)) > 0 && (
                            <span className="text-rose-600 dark:text-rose-400 font-medium">
                              Desc: -{formatCurrency(item.descontoItemValor)}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="p-4 text-center rounded-xl bg-slate-50 dark:bg-[#050811] text-xs text-slate-500">
                  Nenhum item carregado.
                </div>
              )
            )}
          </div>

          {/* Resumo Financeiro & Condições de Pagamento */}
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#050811] border border-slate-200 dark:border-zinc-800/80 space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-bold text-sky-700 dark:text-sky-300">
                <CreditCard className="h-4 w-4 text-sky-600 dark:text-[#00e5ff]" />
                <span>Condições & Pagamento</span>
              </div>
            </div>

            {isDraft ? (
              /* Campos editáveis no Rascunho */
              <div className="space-y-3 pt-1">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-zinc-400 mb-1">
                    Forma de Pagamento
                  </label>
                  <select
                    value={formaPagamentoId}
                    onChange={(e) => {
                      setFormaPagamentoId(e.target.value);
                      setHasUnsavedChanges(true);
                    }}
                    className="w-full rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 text-xs text-slate-900 dark:text-white focus:border-sky-500 focus:outline-none"
                  >
                    <option value="">Selecione uma forma de pagamento...</option>
                    {formasPagamento.map((fp) => (
                      <option key={fp.id} value={fp.id}>
                        {fp.nome}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-zinc-400 mb-1">
                    Condição de Pagamento
                  </label>
                  <input
                    type="text"
                    value={condicaoPagamento}
                    onChange={(e) => {
                      setCondicaoPagamento(e.target.value);
                      setHasUnsavedChanges(true);
                    }}
                    placeholder="Ex: À vista, 30 dias, 3x..."
                    className="w-full rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 text-xs text-slate-900 dark:text-white focus:border-sky-500 focus:outline-none"
                  />
                </div>

                {/* Desconto e Frete Inputs */}
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 dark:text-zinc-400 uppercase">
                      Desconto (R$)
                    </label>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={descontoValor}
                      onChange={(e) => handleDescontoValorChange(e.target.value)}
                      className="w-full mt-1 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 text-xs text-slate-900 dark:text-white focus:border-sky-500 focus:outline-none font-medium"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 dark:text-zinc-400 uppercase">
                      Frete (R$)
                    </label>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={valorFrete}
                      onChange={(e) => {
                        setValorFrete(e.target.value);
                        setHasUnsavedChanges(true);
                      }}
                      className="w-full mt-1 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 text-xs text-slate-900 dark:text-white focus:border-sky-500 focus:outline-none font-medium"
                    />
                  </div>
                </div>
              </div>
            ) : (
              /* Resumo não editável */
              <div className="space-y-1">
                <div className="flex items-center justify-between text-slate-600 dark:text-zinc-300">
                  <span>Forma de Pagamento:</span>
                  <span className="font-bold text-slate-900 dark:text-white">
                    {vendaFull?.formaPagamentoNome || venda.formaPagamentoNome || 'Não informada'}
                  </span>
                </div>

                {venda.condicaoPagamento && (
                  <div className="flex items-center justify-between text-slate-600 dark:text-zinc-300">
                    <span>Condição:</span>
                    <span className="font-medium text-slate-900 dark:text-white">{venda.condicaoPagamento}</span>
                  </div>
                )}
              </div>
            )}

            {/* Linhas de Valores Calculados */}
            <div className="pt-2 border-t border-slate-200 dark:border-zinc-800 space-y-1 text-slate-500 dark:text-zinc-400">
              <div className="flex justify-between">
                <span>Subtotal:</span>
                <span>{formatCurrency(currentSubtotal)}</span>
              </div>

              {parseFloat(descontoValor) > 0 && (
                <div className="flex justify-between text-rose-600 dark:text-rose-400">
                  <span>Desconto:</span>
                  <span>- {formatCurrency(descontoValor)}</span>
                </div>
              )}

              {parseFloat(valorFrete) > 0 && (
                <div className="flex justify-between text-slate-700 dark:text-zinc-300">
                  <span>Frete:</span>
                  <span>+ {formatCurrency(valorFrete)}</span>
                </div>
              )}

              <div className="flex justify-between pt-1 border-t border-slate-200/60 dark:border-zinc-800/60 font-bold text-sm text-slate-900 dark:text-[#00e5ff]">
                <span>Total:</span>
                <span>{formatCurrency(currentTotal)}</span>
              </div>
            </div>
          </div>

          {/* Vendedor e Data */}
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#050811] border border-slate-200 dark:border-zinc-800/80 space-y-1 text-xs">
            <div className="flex items-center justify-between text-slate-500 dark:text-zinc-400">
              <span className="flex items-center gap-1.5">
                <User className="h-3.5 w-3.5 text-sky-600 dark:text-[#00e5ff]" />
                Vendedor:
              </span>
              <span className="text-slate-900 dark:text-white font-medium">
                {venda.vendedorNome || 'Não informado'}
              </span>
            </div>

            <div className="flex items-center justify-between text-slate-500 dark:text-zinc-400">
              <span className="flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 text-slate-400 dark:text-zinc-400" />
                Data Emissão:
              </span>
              <span className="text-slate-700 dark:text-zinc-200">{dataEmissaoStr}</span>
            </div>
          </div>

          {/* Observações */}
          {isDraft ? (
            <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#050811] border border-slate-200 dark:border-zinc-800/80 space-y-1.5 text-xs">
              <span className="text-[10px] font-bold text-slate-400 uppercase">Observações da Venda:</span>
              <textarea
                rows={2}
                value={observacoes}
                onChange={(e) => {
                  setObservacoes(e.target.value);
                  setHasUnsavedChanges(true);
                }}
                placeholder="Observações internas ou para o cliente..."
                className="w-full rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:border-sky-500 focus:outline-none"
              />
            </div>
          ) : venda.observacoes ? (
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#050811] border border-slate-200 dark:border-zinc-800/80 space-y-1 text-xs">
              <span className="text-[10px] font-bold text-slate-400 uppercase">Observações:</span>
              <p className="text-slate-700 dark:text-zinc-300">{venda.observacoes}</p>
            </div>
          ) : null}
        </div>

        {/* Drawer Footer com Ações de Status e Salvar */}
        <div className="p-4 pb-[max(env(safe-area-inset-bottom),16px)] bg-slate-50 dark:bg-[#050811] border-t border-slate-200 dark:border-zinc-800/80 space-y-2.5">
          
          {/* Botão de Salvar Alterações no Rascunho */}
          {isDraft && (
            <button
              type="button"
              onClick={handleSaveChanges}
              disabled={loadingSave || loadingDetails}
              className={cn(
                "w-full flex items-center justify-center gap-2 py-3 px-3 rounded-xl font-bold text-xs shadow-md active:scale-98 disabled:opacity-50 cursor-pointer transition-all",
                hasUnsavedChanges
                  ? "bg-gradient-to-r from-amber-400 via-amber-500 to-amber-600 text-black shadow-amber-500/20 animate-pulse"
                  : "bg-gradient-to-r from-[#00e5ff] via-[#38bdf8] to-[#0284c7] text-black"
              )}
            >
              {loadingSave ? (
                <Loader2 className="h-4 w-4 animate-spin stroke-[2.5]" />
              ) : (
                <Save className="h-4 w-4 stroke-[2.5]" />
              )}
              <span>{hasUnsavedChanges ? 'Salvar Alterações do Rascunho' : 'Alterações Salvas'}</span>
            </button>
          )}

          {/* Botão de Destaque: Imprimir Recibo */}
          <button
            type="button"
            onClick={handlePrintPdf}
            disabled={loadingDetails || !vendaFull}
            className={cn(
              "w-full flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl font-bold text-xs border active:scale-98 disabled:opacity-50 cursor-pointer transition-all",
              isDraft
                ? "bg-white dark:bg-zinc-900 border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-300"
                : "bg-gradient-to-r from-[#00e5ff] via-[#38bdf8] to-[#0284c7] text-black shadow-md"
            )}
          >
            <Printer className="h-4 w-4 stroke-[2.5]" />
            <span>Imprimir Recibo de Venda (PDF)</span>
          </button>

          <span className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400 uppercase tracking-wider block pt-1">
            Ações de Status:
          </span>

          <div className="flex flex-wrap gap-2">
            {(venda.status === 'RASCUNHO' || venda.status === 'AGUARDANDO_APROVACAO') && (
              <>
                <button
                  disabled={loadingStatus || loadingSave}
                  onClick={() => handleStatusChange('APROVADA')}
                  className="flex-1 flex items-center justify-center gap-1.5 py-3 px-3 rounded-xl bg-sky-50 border border-sky-200 text-sky-700 dark:bg-sky-500/20 dark:border-sky-500/40 dark:text-sky-300 font-bold text-xs active:scale-95 disabled:opacity-50 cursor-pointer shadow-xs"
                >
                  <CheckCircle2 className="h-4 w-4 text-sky-600 dark:text-sky-400" />
                  <span>Aprovar</span>
                </button>

                <button
                  disabled={loadingStatus || loadingSave}
                  onClick={() => handleStatusChange('FATURADA')}
                  className="flex-1 flex items-center justify-center gap-1.5 py-3 px-3 rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 text-white font-bold text-xs shadow-md active:scale-95 disabled:opacity-50 cursor-pointer"
                >
                  <FileCheck className="h-4 w-4" />
                  <span>Faturar</span>
                </button>
              </>
            )}

            {venda.status === 'APROVADA' && (
              <button
                disabled={loadingStatus}
                onClick={() => handleStatusChange('FATURADA')}
                className="flex-1 flex items-center justify-center gap-1.5 py-3 px-3 rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 text-white font-bold text-xs shadow-md active:scale-95 disabled:opacity-50 cursor-pointer"
              >
                {loadingStatus ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <>
                    <FileCheck className="h-4 w-4" />
                    <span>Faturar Venda</span>
                  </>
                )}
              </button>
            )}

            {venda.status !== 'CANCELADA' && (
              <button
                disabled={loadingStatus}
                onClick={() => setShowCancelModal(true)}
                className="flex items-center justify-center gap-1 py-3 px-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 hover:bg-rose-100 dark:bg-rose-500/15 dark:border-rose-500/30 dark:text-rose-400 text-xs font-semibold active:scale-95 disabled:opacity-50 cursor-pointer shadow-xs"
              >
                <XCircle className="h-4 w-4" />
                <span>Cancelar</span>
              </button>
            )}

            {venda.status === 'CANCELADA' && (
              <div className="w-full py-2.5 px-3 rounded-xl bg-rose-50/60 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-500/30 text-center text-xs text-rose-700 dark:text-rose-300">
                Esta venda foi cancelada.
              </div>
            )}
          </div>
        </div>

        {/* Modal / Bottom Sheet para Adicionar Produto */}
        {showProductModal && (
          <div className="absolute inset-0 z-50 bg-white/98 dark:bg-[#0a0f1d]/98 backdrop-blur-md p-5 pb-[max(env(safe-area-inset-bottom),20px)] flex flex-col justify-between animate-in fade-in">
            <div className="space-y-3 flex-1 flex flex-col overflow-hidden">
              <div className="flex items-center justify-between pb-2 border-b border-slate-200 dark:border-zinc-800">
                <h3 className="text-base font-bold text-slate-900 dark:text-[#00e5ff] flex items-center gap-2">
                  <Package className="h-5 w-5 text-sky-600 dark:text-[#00e5ff]" />
                  Adicionar Produto
                </h3>
                <button
                  type="button"
                  onClick={() => setShowProductModal(false)}
                  className="h-8 w-8 rounded-full bg-slate-100 dark:bg-zinc-800 flex items-center justify-center text-slate-500 dark:text-zinc-400 hover:bg-slate-200 dark:hover:bg-zinc-700 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Barra de Busca de Produtos */}
              <div className="relative">
                <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 dark:text-zinc-400" />
                <input
                  type="text"
                  autoFocus
                  value={produtoSearch}
                  onChange={(e) => setProdutoSearch(e.target.value)}
                  placeholder="Buscar produto por nome ou código..."
                  className="w-full rounded-2xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-[#050811] pl-10 pr-9 py-2.5 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:border-sky-500 focus:outline-none"
                />
                {produtoSearch && (
                  <button
                    type="button"
                    onClick={() => setProdutoSearch('')}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-white cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              {/* Lista de Resultados */}
              <div className="flex-1 overflow-y-auto space-y-2 pr-1 pt-1">
                {loadingSelects ? (
                  <div className="py-12 flex flex-col items-center justify-center text-slate-400 dark:text-zinc-400 space-y-2">
                    <Loader2 className="h-6 w-6 animate-spin text-sky-600 dark:text-[#00e5ff]" />
                    <span className="text-xs">Carregando catálogo de produtos...</span>
                  </div>
                ) : filteredProdutos.length > 0 ? (
                  filteredProdutos.map((p) => {
                    const preco = parseFloat(String(p.precoVenda || '0'));
                    const estoque = parseFloat(String(p.estoqueAtual || '0'));
                    const isSelected = itens.some((i) => i.produtoId === p.id);

                    return (
                      <div
                        key={p.id}
                        onClick={() => handleAddProduct(p)}
                        className={cn(
                          "p-3 rounded-2xl border flex items-center justify-between gap-3 active:scale-[0.99] cursor-pointer transition-all",
                          isSelected
                            ? "border-sky-300 dark:border-sky-500/50 bg-sky-50/50 dark:bg-sky-950/20"
                            : "border-slate-200/90 dark:border-zinc-800 bg-slate-50/60 dark:bg-[#050811] hover:border-sky-400"
                        )}
                      >
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5">
                            {p.codigo && (
                              <span className="text-[10px] font-mono font-bold text-slate-500 dark:text-zinc-400 bg-slate-200 dark:bg-zinc-800 px-1.5 py-0.2 rounded">
                                #{p.codigo}
                              </span>
                            )}
                            <span className="text-xs font-bold text-slate-900 dark:text-white truncate block">
                              {p.descricao}
                            </span>
                          </div>
                          
                          <div className="flex items-center gap-3 text-[11px] text-slate-500 dark:text-zinc-400 mt-1">
                            <span>Un: {p.unidadeMedida || 'UND'}</span>
                            <span className={cn(
                              "font-medium",
                              estoque > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"
                            )}>
                              Estoque: {estoque}
                            </span>
                          </div>
                        </div>

                        <div className="text-right shrink-0 flex items-center gap-2">
                          <div>
                            <span className="text-xs font-extrabold text-slate-900 dark:text-[#00e5ff] block">
                              {formatCurrency(preco)}
                            </span>
                            {isSelected && (
                              <span className="text-[10px] text-sky-600 dark:text-sky-400 font-semibold">
                                Na venda
                              </span>
                            )}
                          </div>

                          <div className="h-8 w-8 rounded-xl bg-sky-500 text-white flex items-center justify-center shadow-xs">
                            <Plus className="h-4 w-4 stroke-[3]" />
                          </div>
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <div className="py-12 text-center text-slate-400 dark:text-zinc-500 text-xs">
                    Nenhum produto encontrado com o termo pesquisado.
                  </div>
                )}
              </div>
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-zinc-800">
              <button
                type="button"
                onClick={() => setShowProductModal(false)}
                className="w-full py-3 rounded-xl bg-slate-100 dark:bg-zinc-800 text-xs font-bold text-slate-700 dark:text-zinc-300 hover:bg-slate-200 cursor-pointer"
              >
                Fechar Catálogo
              </button>
            </div>
          </div>
        )}

        {/* Modal Intermediário para Cancelamento */}
        {showCancelModal && (
          <div className="absolute inset-0 z-50 bg-white/95 dark:bg-[#0a0f1d]/95 backdrop-blur-md p-5 pb-[max(env(safe-area-inset-bottom),20px)] flex flex-col justify-between animate-in fade-in">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-rose-600 dark:text-rose-400 flex items-center gap-2">
                  <AlertTriangle className="h-5 w-5" />
                  Cancelar Venda #{venda.numero}
                </h3>
                <button
                  onClick={() => setShowCancelModal(false)}
                  className="h-8 w-8 rounded-full bg-slate-100 dark:bg-zinc-800 flex items-center justify-center text-slate-500 dark:text-zinc-400"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <p className="text-xs text-slate-600 dark:text-zinc-300">
                Tem certeza que deseja cancelar esta venda? O estoque será estornado e os títulos a receber cancelados automaticamente.
              </p>

              <textarea
                rows={3}
                value={motivoCancelamento}
                onChange={(e) => setMotivoCancelamento(e.target.value)}
                placeholder="Motivo do cancelamento (opcional)..."
                className="w-full rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-[#050811] p-3 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:border-rose-500 focus:outline-none"
              />
            </div>

            <div className="flex gap-2 pt-3">
              <button
                type="button"
                onClick={() => setShowCancelModal(false)}
                className="flex-1 py-3 rounded-xl bg-slate-100 dark:bg-zinc-800 text-xs font-semibold text-slate-700 dark:text-zinc-300 hover:bg-slate-200"
              >
                Voltar
              </button>
              <button
                type="button"
                disabled={loadingStatus}
                onClick={() => handleStatusChange('CANCELADA', motivoCancelamento)}
                className="flex-1 py-3 rounded-xl bg-rose-600 text-xs font-bold text-white disabled:opacity-50 flex items-center justify-center gap-2 shadow-md hover:bg-rose-700"
              >
                {loadingStatus ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <span>Confirmar Cancelamento</span>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
