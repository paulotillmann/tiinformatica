'use client';

import * as React from 'react';
import {
  ShoppingCart,
  Plus,
  Trash2,
  Search,
  Package,
  Truck,
  Receipt,
  X,
  Check,
  AlertCircle,
  Loader2,
} from 'lucide-react';
import {
  maskCurrency,
  parseCurrencyInput,
  formatCurrencyBRL,
} from '@/lib/utils/masks-and-validators';
import type { ItemCompraFormData, ProdutoOption } from '@/components/contas-pagar/types';

interface ItensCompraSectionProps {
  itens: ItemCompraFormData[];
  onItensChange: (itens: ItemCompraFormData[]) => void;
  produtos: ProdutoOption[];
  isLoadingProdutos: boolean;
  // Valores auxiliares
  valorFrete: string;
  onValorFreteChange: (v: string) => void;
  valorOutrasDespesas: string;
  onValorOutrasDespesasChange: (v: string) => void;
  // Checkboxes
  darEntradaEstoque: boolean;
  onDarEntradaEstoqueChange: (v: boolean) => void;
  atualizarPrecoCusto: boolean;
  onAtualizarPrecoCustoChange: (v: boolean) => void;
  // NF
  numeroNf: string;
  onNumeroNfChange: (v: string) => void;
  serieNf: string;
  onSerieNfChange: (v: string) => void;
}

export function ItensCompraSection({
  itens,
  onItensChange,
  produtos,
  isLoadingProdutos,
  valorFrete,
  onValorFreteChange,
  valorOutrasDespesas,
  onValorOutrasDespesasChange,
  darEntradaEstoque,
  onDarEntradaEstoqueChange,
  atualizarPrecoCusto,
  onAtualizarPrecoCustoChange,
  numeroNf,
  onNumeroNfChange,
  serieNf,
  onSerieNfChange,
}: ItensCompraSectionProps) {
  const [productSearch, setProductSearch] = React.useState('');
  const [isDropdownOpen, setIsDropdownOpen] = React.useState(false);
  const searchContainerRef = React.useRef<HTMLDivElement>(null);

  // Fechar dropdown ao clicar fora
  React.useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(event.target as Node)
      ) {
        setIsDropdownOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Filtro de busca de produtos
  const filteredProducts = React.useMemo(() => {
    if (!productSearch.trim()) {
      return produtos.slice(0, 30);
    }
    const search = productSearch.toLowerCase().trim();
    return produtos
      .filter((p) => {
        const descMatch = p.descricao?.toLowerCase().includes(search);
        const eanMatch = p.codigoEan ? p.codigoEan.toLowerCase().includes(search) : false;
        const codMatch = String(p.codigo || '').includes(search);
        return descMatch || eanMatch || codMatch;
      })
      .slice(0, 40);
  }, [produtos, productSearch]);

  // Subtotal calculado
  const subtotalItens = React.useMemo(() => {
    return itens.reduce((acc, item) => {
      return acc + parseCurrencyInput(item.valorTotalItem);
    }, 0);
  }, [itens]);

  const freteVal = parseCurrencyInput(valorFrete);
  const despesasVal = parseCurrencyInput(valorOutrasDespesas);
  const totalCompra = subtotalItens + freteVal + despesasVal;

  // Adicionar produto selecionado do dropdown
  const handleSelectProduto = (prod: ProdutoOption) => {
    const custoNumber = prod.precoCusto ? parseFloat(prod.precoCusto) : 0;
    const custoFormatado = custoNumber > 0
      ? custoNumber.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : '0,00';

    // Verificar se já existe na lista
    const existingIndex = itens.findIndex((i) => i.produtoId === prod.id);

    if (existingIndex >= 0) {
      // Incrementa a quantidade em 1
      const updated = [...itens];
      const item = { ...updated[existingIndex] };
      const currentQty = parseFloat(String(item.quantidade).replace(',', '.')) || 0;
      const newQty = currentQty + 1;
      item.quantidade = String(newQty);

      const unitVal = parseCurrencyInput(item.valorUnitario);
      item.valorTotalItem = (newQty * unitVal).toFixed(2);
      updated[existingIndex] = item;
      onItensChange(updated);
    } else {
      // Adiciona novo item
      const newItem: ItemCompraFormData = {
        id: `temp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        produtoId: prod.id,
        produtoDescricao: prod.descricao,
        produtoUnidade: prod.unidadeMedida || 'UND',
        quantidade: '1',
        valorUnitario: custoFormatado,
        valorTotalItem: (1 * custoNumber).toFixed(2),
      };
      onItensChange([...itens, newItem]);
    }

    setProductSearch('');
    setIsDropdownOpen(false);
  };

  // Adicionar item manual em branco
  const handleAddManualItem = () => {
    const newItem: ItemCompraFormData = {
      id: `temp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      produtoId: '',
      produtoDescricao: '',
      produtoUnidade: 'UND',
      quantidade: '1',
      valorUnitario: '0,00',
      valorTotalItem: '0.00',
    };
    onItensChange([...itens, newItem]);
  };

  // Remover item
  const handleRemoveItem = (index: number) => {
    const updated = itens.filter((_, i) => i !== index);
    onItensChange(updated);
  };

  // Atualizar campo de um item na tabela
  const handleItemChange = (
    index: number,
    field: keyof ItemCompraFormData,
    value: string,
  ) => {
    const updated = [...itens];
    const item = { ...updated[index] };

    if (field === 'produtoId') {
      const prod = produtos.find((p) => p.id === value);
      if (prod) {
        item.produtoId = value;
        item.produtoDescricao = prod.descricao;
        item.produtoUnidade = prod.unidadeMedida || 'UND';
        if (prod.precoCusto && parseCurrencyInput(prod.precoCusto) > 0 && (!item.valorUnitario || item.valorUnitario === '0,00')) {
          const custoNumber = parseFloat(prod.precoCusto);
          item.valorUnitario = custoNumber.toLocaleString('pt-BR', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          });
        }
      }
    } else if (field === 'quantidade') {
      item.quantidade = value;
    } else if (field === 'valorUnitario') {
      item.valorUnitario = maskCurrency(value);
    } else {
      (item as Record<string, string>)[field] = value;
    }

    // Recalcular total do item
    const qty = parseFloat(String(item.quantidade).replace(',', '.')) || 0;
    const unitVal = parseCurrencyInput(item.valorUnitario);
    const totalItem = qty * unitVal;
    item.valorTotalItem = totalItem.toFixed(2);

    updated[index] = item;
    onItensChange(updated);
  };

  return (
    <div className="rounded-4 border border-amber-500/30 bg-amber-500/5 p-4 sm:p-5 space-y-4 animate-in fade-in slide-in-from-top-2 duration-300">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-amber-500/20">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-3 bg-amber-500/15 text-amber-600">
            <ShoppingCart size={18} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xs lg:text-sm font-bold text-fg-primary block">
                Itens de Compra de Produtos
              </span>
              {itens.length > 0 && (
                <span className="text-xs font-semibold text-amber-600 bg-amber-500/15 px-2.5 py-0.5 rounded-full">
                  {itens.length} {itens.length === 1 ? 'item adicionado' : 'itens adicionados'}
                </span>
              )}
            </div>
            <span className="text-xs text-fg-muted">
              Busque os produtos adquiridos para compor automaticamente o valor do título
            </span>
          </div>
        </div>
      </div>

      {/* Dados da NF de Entrada */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className="text-xs lg:text-sm font-semibold text-fg-secondary mb-1.5 block">
            <Receipt size={14} className="inline mr-1" />
            Número da NF de Entrada (Opcional)
          </label>
          <input
            type="text"
            value={numeroNf}
            onChange={(e) => onNumeroNfChange(e.target.value)}
            placeholder="Ex: 048912"
            className="h-10 w-full rounded-3 border border-border bg-surface px-3.5 text-xs lg:text-sm font-mono text-fg-primary placeholder:text-fg-muted focus:border-accent-9"
          />
        </div>
        <div>
          <label className="text-xs lg:text-sm font-semibold text-fg-secondary mb-1.5 block">
            Série NF (Opcional)
          </label>
          <input
            type="text"
            value={serieNf}
            onChange={(e) => onSerieNfChange(e.target.value)}
            placeholder="1"
            className="h-10 w-full rounded-3 border border-border bg-surface px-3.5 text-xs lg:text-sm font-mono text-fg-primary placeholder:text-fg-muted focus:border-accent-9"
          />
        </div>
      </div>

      {/* ─── Campo de Busca e Autocomplete de Produtos ─── */}
      <div ref={searchContainerRef} className="relative space-y-1.5">
        <label className="text-xs lg:text-sm font-semibold text-fg-secondary flex items-center justify-between">
          <span className="flex items-center gap-1.5">
            <Package size={15} className="text-amber-600" />
            Adicionar Produto à Compra
          </span>
          <span className="text-xs text-fg-muted font-normal">
            {produtos.length} produtos disponíveis no catálogo
          </span>
        </label>

        <div className="relative">
          <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-fg-muted" />
          <input
            type="text"
            placeholder="Buscar produto por descrição, EAN ou código..."
            value={productSearch}
            onChange={(e) => {
              setProductSearch(e.target.value);
              setIsDropdownOpen(true);
            }}
            onFocus={() => setIsDropdownOpen(true)}
            className="h-10.5 w-full rounded-3 border border-border bg-surface pl-10 pr-10 text-xs lg:text-sm text-fg-primary placeholder:text-fg-muted focus:border-amber-500 focus:ring-1 focus:ring-amber-500"
          />
          {productSearch && (
            <button
              type="button"
              onClick={() => {
                setProductSearch('');
                setIsDropdownOpen(false);
              }}
              className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-brand-100 text-fg-muted hover:text-fg-primary transition-colors cursor-pointer"
              title="Limpar busca"
            >
              <X size={15} />
            </button>
          )}
        </div>

        {/* Dropdown de Resultados da Busca */}
        {isDropdownOpen && (
          <div className="absolute z-30 top-full mt-1 w-full rounded-3 border border-border bg-surface shadow-xl max-h-72 overflow-y-auto divide-y divide-border/40 animate-in fade-in zoom-in-95 duration-150">
            {isLoadingProdutos ? (
              <div className="p-4 text-center text-xs lg:text-sm text-fg-muted flex items-center justify-center gap-2">
                <Loader2 size={16} className="animate-spin text-amber-600" />
                <span>Carregando catálogo de produtos...</span>
              </div>
            ) : filteredProducts.length > 0 ? (
              filteredProducts.map((p) => {
                const isSelected = itens.some((i) => i.produtoId === p.id);
                const custoNum = p.precoCusto ? parseFloat(p.precoCusto) : 0;
                const estNum = p.estoqueAtual ? parseFloat(p.estoqueAtual) : 0;

                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => handleSelectProduto(p)}
                    className="w-full text-left px-4 py-3 text-xs lg:text-sm hover:bg-amber-500/10 transition-colors flex items-center justify-between gap-3 cursor-pointer group"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-bold text-amber-600 bg-amber-500/10 px-2 py-0.5 rounded shrink-0">
                          #{String(p.codigo || '').padStart(3, '0')}
                        </span>
                        <span className="font-semibold text-fg-primary group-hover:text-amber-700 dark:group-hover:text-amber-300 truncate">
                          {p.descricao}
                        </span>
                        <span className="text-xs text-fg-muted font-normal shrink-0">
                          ({p.unidadeMedida || 'UND'})
                        </span>
                      </div>
                      {p.codigoEan && (
                        <span className="text-xs font-mono text-fg-muted block mt-0.5">
                          EAN: {p.codigoEan}
                        </span>
                      )}
                    </div>

                    <div className="text-right shrink-0 flex items-center gap-3">
                      <div>
                        <div className="font-mono font-bold text-fg-primary text-xs lg:text-sm">
                          {formatCurrencyBRL(custoNum)}
                        </div>
                        <div className="text-xs text-fg-muted">
                          Est: {estNum.toFixed(0)} {p.unidadeMedida || 'UND'}
                        </div>
                      </div>
                      {isSelected ? (
                        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600" title="Já na lista">
                          <Check size={14} />
                        </span>
                      ) : (
                        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-amber-500/10 text-amber-600 opacity-0 group-hover:opacity-100 transition-opacity">
                          <Plus size={14} />
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            ) : (
              <div className="p-4 text-center text-xs lg:text-sm text-fg-muted">
                <AlertCircle size={18} className="mx-auto text-fg-muted/60 mb-1" />
                <p className="font-semibold text-fg-secondary">Nenhum produto encontrado</p>
                <p className="text-xs">Nenhum produto corresponde a &quot;{productSearch}&quot;</p>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ─── Tabela de Itens Adicionados ─── */}
      <div className="rounded-3 border border-border bg-surface overflow-hidden shadow-xs">
        <table className="w-full text-left">
          <thead className="bg-brand-100/70 border-b border-border text-fg-muted font-bold text-xs uppercase">
            <tr>
              <th className="py-3 px-3.5 w-8 text-center">#</th>
              <th className="py-3 px-3.5">Produto Selecionado</th>
              <th className="py-3 px-3.5 w-28 text-center">Qtd</th>
              <th className="py-3 px-3.5 w-36 text-right">Vlr Unitário</th>
              <th className="py-3 px-3.5 w-36 text-right">Vlr Total</th>
              <th className="py-3 px-3.5 w-10 text-center"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/40 text-xs lg:text-sm">
            {itens.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-xs lg:text-sm text-fg-muted">
                  <div className="flex flex-col items-center gap-2">
                    <Package size={28} className="text-fg-muted/40" />
                    <p className="font-semibold text-fg-secondary text-sm">Nenhum produto adicionado à compra</p>
                    <p className="text-xs text-fg-muted">
                      Utilize o campo de busca acima para pesquisar e adicionar produtos
                    </p>
                  </div>
                </td>
              </tr>
            ) : (
              itens.map((item, idx) => (
                <tr key={item.id} className="hover:bg-brand-50/60 group transition-colors">
                  {/* Número */}
                  <td className="py-3 px-3.5 text-center font-mono font-bold text-fg-muted text-xs">
                    {idx + 1}
                  </td>

                  {/* Produto */}
                  <td className="py-3 px-3.5">
                    {item.produtoDescricao ? (
                      <div>
                        <span className="font-semibold text-fg-primary text-xs lg:text-sm block">
                          {item.produtoDescricao}
                        </span>
                        <span className="text-xs text-fg-muted uppercase">
                          Unidade: {item.produtoUnidade || 'UND'}
                        </span>
                      </div>
                    ) : (
                      <select
                        value={item.produtoId}
                        onChange={(e) => handleItemChange(idx, 'produtoId', e.target.value)}
                        className="h-9 w-full rounded-2 border border-border bg-surface px-2.5 text-xs lg:text-sm text-fg-primary focus:border-accent-9"
                      >
                        <option value="">Selecione um produto...</option>
                        {produtos.map((p) => (
                          <option key={p.id} value={p.id}>
                            #{p.codigo} — {p.descricao} ({p.unidadeMedida})
                          </option>
                        ))}
                      </select>
                    )}
                  </td>

                  {/* Quantidade */}
                  <td className="py-3 px-3.5">
                    <input
                      type="text"
                      value={item.quantidade}
                      onChange={(e) => handleItemChange(idx, 'quantidade', e.target.value)}
                      placeholder="1"
                      className="h-9 w-full rounded-2 border border-border bg-surface px-2.5 text-xs lg:text-sm font-mono font-bold text-fg-primary text-center focus:border-amber-500 focus:ring-1 focus:ring-amber-500"
                    />
                  </td>

                  {/* Valor Unitário */}
                  <td className="py-3 px-3.5">
                    <div className="relative">
                      <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-bold text-fg-muted">R$</span>
                      <input
                        type="text"
                        value={item.valorUnitario}
                        onChange={(e) => handleItemChange(idx, 'valorUnitario', e.target.value)}
                        placeholder="0,00"
                        className="h-9 w-full rounded-2 border border-border bg-surface pl-8 pr-2.5 text-xs lg:text-sm font-mono text-fg-primary text-right focus:border-amber-500 focus:ring-1 focus:ring-amber-500"
                      />
                    </div>
                  </td>

                  {/* Valor Total */}
                  <td className="py-3 px-3.5 text-right">
                    <span className="font-mono font-bold text-fg-primary text-xs lg:text-sm">
                      {formatCurrencyBRL(parseCurrencyInput(item.valorTotalItem))}
                    </span>
                  </td>

                  {/* Remover */}
                  <td className="py-3 px-3.5 text-center">
                    <button
                      type="button"
                      onClick={() => handleRemoveItem(idx)}
                      className="p-1.5 rounded text-fg-muted hover:text-rose-600 hover:bg-rose-500/10 transition-colors cursor-pointer"
                      title="Remover item"
                    >
                      <Trash2 size={16} />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Botão Adicionar Item Manual */}
      <div className="flex justify-end">
        <button
          type="button"
          onClick={handleAddManualItem}
          className="inline-flex items-center gap-1.5 rounded-3 border border-border bg-surface px-3.5 py-2 text-xs lg:text-sm font-semibold text-fg-secondary hover:bg-brand-100 transition-colors cursor-pointer"
        >
          <Plus size={15} />
          <span>+ Adicionar Item Avulso</span>
        </button>
      </div>

      {/* ─── Resumo de Valores ─── */}
      {itens.length > 0 && (
        <div className="rounded-3 border border-border bg-surface p-4.5 space-y-3 text-xs lg:text-sm">
          {/* Subtotal */}
          <div className="flex items-center justify-between">
            <span className="text-fg-muted font-semibold">Subtotal dos Itens:</span>
            <span className="font-mono font-bold text-fg-primary">
              {formatCurrencyBRL(subtotalItens)}
            </span>
          </div>

          {/* Frete */}
          <div className="flex items-center justify-between gap-3">
            <span className="text-fg-muted font-semibold flex items-center gap-1.5">
              <Truck size={14} />
              Frete:
            </span>
            <div className="relative w-40">
              <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-bold text-fg-muted">R$</span>
              <input
                type="text"
                value={valorFrete}
                onChange={(e) => onValorFreteChange(maskCurrency(e.target.value))}
                placeholder="0,00"
                className="h-8.5 w-full rounded-2 border border-border bg-brand-50 pl-8 pr-2.5 text-xs lg:text-sm font-mono text-fg-primary focus:border-amber-500 text-right"
              />
            </div>
          </div>

          {/* Outras Despesas */}
          <div className="flex items-center justify-between gap-3">
            <span className="text-fg-muted font-semibold">Outras Despesas / Acréscimos:</span>
            <div className="relative w-40">
              <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-bold text-fg-muted">R$</span>
              <input
                type="text"
                value={valorOutrasDespesas}
                onChange={(e) => onValorOutrasDespesasChange(maskCurrency(e.target.value))}
                placeholder="0,00"
                className="h-8.5 w-full rounded-2 border border-border bg-brand-50 pl-8 pr-2.5 text-xs lg:text-sm font-mono text-fg-primary focus:border-amber-500 text-right"
              />
            </div>
          </div>

          {/* Linha divisória */}
          <div className="border-t border-border/60 pt-3">
            <div className="flex items-center justify-between">
              <span className="text-xs lg:text-sm font-bold text-fg-primary">Valor Total da Compra:</span>
              <span className="font-mono font-bold text-base lg:text-lg text-amber-600 dark:text-amber-400">
                {formatCurrencyBRL(totalCompra)}
              </span>
            </div>
            <p className="text-xs text-fg-muted mt-1">
              Este valor preenche automaticamente o campo &quot;Valor Original&quot; do título (permitindo ajustes caso necessário)
            </p>
          </div>
        </div>
      )}

      {/* ─── Checkboxes de Processamento ─── */}
      {itens.length > 0 && (
        <div className="rounded-3 border border-sky-500/20 bg-sky-500/5 p-4 space-y-3">
          <span className="text-xs lg:text-sm font-bold text-fg-primary block">
            Opções de Integração ao Salvar
          </span>

          <label className="flex items-start gap-2.5 cursor-pointer group">
            <input
              type="checkbox"
              checked={darEntradaEstoque}
              onChange={(e) => onDarEntradaEstoqueChange(e.target.checked)}
              className="mt-0.5 h-4.5 w-4.5 rounded border-border text-amber-600 focus:ring-amber-500 cursor-pointer"
            />
            <div>
              <span className="text-xs lg:text-sm font-semibold text-fg-primary group-hover:text-amber-600 transition-colors">
                Dar entrada no estoque ao salvar
              </span>
              <span className="text-xs text-fg-muted block">
                Gera movimentação de entrada e atualiza o estoque atual dos produtos selecionados
              </span>
            </div>
          </label>

          <label className="flex items-start gap-2.5 cursor-pointer group">
            <input
              type="checkbox"
              checked={atualizarPrecoCusto}
              onChange={(e) => onAtualizarPrecoCustoChange(e.target.checked)}
              className="mt-0.5 h-4.5 w-4.5 rounded border-border text-amber-600 focus:ring-amber-500 cursor-pointer"
            />
            <div>
              <span className="text-xs lg:text-sm font-semibold text-fg-primary group-hover:text-amber-600 transition-colors">
                Atualizar preço de custo dos produtos
              </span>
              <span className="text-xs text-fg-muted block">
                Atualiza o preço de custo no cadastro do produto com base no valor unitário desta compra
              </span>
            </div>
          </label>
        </div>
      )}
    </div>
  );
}
