'use client';

import * as React from 'react';
import { ShoppingCart, Package, Truck } from 'lucide-react';
import { formatCurrencyBRL } from '@/lib/utils/masks-and-validators';
import type { ItemContaPagar } from '@/db/schema/itens-conta-pagar';

interface ItensCompraViewerProps {
  itens: ItemContaPagar[];
  subtotalItens?: string | null;
  valorFrete?: string | null;
  valorOutrasDespesas?: string | null;
  valorOriginal?: string | null;
  isLoading?: boolean;
}

export function ItensCompraViewer({
  itens,
  subtotalItens,
  valorFrete,
  valorOutrasDespesas,
  valorOriginal,
  isLoading,
}: ItensCompraViewerProps) {
  if (isLoading) {
    return (
      <div className="rounded-4 border border-border/80 bg-surface p-4 animate-pulse space-y-3">
        <div className="h-4 w-40 bg-brand-200/60 rounded" />
        <div className="h-24 bg-brand-200/40 rounded" />
      </div>
    );
  }

  if (!itens || itens.length === 0) {
    return null;
  }

  const subtotal = parseFloat(subtotalItens || '0');
  const frete = parseFloat(valorFrete || '0');
  const despesas = parseFloat(valorOutrasDespesas || '0');
  const total = parseFloat(valorOriginal || '0');

  return (
    <div className="rounded-4 border border-amber-500/20 bg-amber-500/5 p-4.5 space-y-3.5 animate-in fade-in duration-200">
      {/* Header */}
      <div className="flex items-center gap-2.5">
        <div className="flex h-8 w-8 items-center justify-center rounded-3 bg-amber-500/15 text-amber-600">
          <ShoppingCart size={16} />
        </div>
        <div>
          <span className="text-xs lg:text-sm font-bold text-fg-primary">
            Itens de Compra
          </span>
          <span className="text-xs text-fg-muted ml-2">
            {itens.length} {itens.length === 1 ? 'item' : 'itens'}
          </span>
        </div>
      </div>

      {/* Tabela readonly */}
      <div className="rounded-3 border border-border bg-surface overflow-hidden">
        <table className="w-full text-left">
          <thead className="bg-brand-100/70 border-b border-border text-fg-muted font-bold text-xs uppercase">
            <tr>
              <th className="py-2.5 px-3.5 w-8">#</th>
              <th className="py-2.5 px-3.5">Produto</th>
              <th className="py-2.5 px-3.5 w-16 text-center">Un.</th>
              <th className="py-2.5 px-3.5 w-20 text-center">Qtd</th>
              <th className="py-2.5 px-3.5 w-28 text-right">Vlr Unit.</th>
              <th className="py-2.5 px-3.5 w-28 text-right">Vlr Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/40 text-xs lg:text-sm">
            {itens.map((item, idx) => (
              <tr key={item.id} className="hover:bg-brand-50/50">
                <td className="py-2.5 px-3.5 font-mono text-fg-muted text-xs">{idx + 1}</td>
                <td className="py-2.5 px-3.5 font-bold text-fg-primary uppercase text-xs lg:text-sm">
                  {item.produtoDescricao}
                </td>
                <td className="py-2.5 px-3.5 text-center text-fg-muted text-xs">
                  {item.produtoUnidade}
                </td>
                <td className="py-2.5 px-3.5 text-center font-mono font-bold text-fg-primary">
                  {parseFloat(String(item.quantidade || '0')).toLocaleString('pt-BR')}
                </td>
                <td className="py-2.5 px-3.5 text-right font-mono text-fg-secondary">
                  {formatCurrencyBRL(item.valorUnitario)}
                </td>
                <td className="py-2.5 px-3.5 text-right font-mono font-bold text-fg-primary">
                  {formatCurrencyBRL(item.valorTotalItem)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Resumo */}
      <div className="rounded-3 border border-border bg-surface p-3.5 space-y-2 text-xs lg:text-sm">
        <div className="flex justify-between">
          <span className="text-fg-muted font-semibold">Subtotal dos Itens:</span>
          <span className="font-mono font-bold text-fg-primary">{formatCurrencyBRL(subtotal)}</span>
        </div>
        {frete > 0 && (
          <div className="flex justify-between">
            <span className="text-fg-muted font-semibold flex items-center gap-1.5">
              <Truck size={13} /> Frete:
            </span>
            <span className="font-mono text-fg-secondary">{formatCurrencyBRL(frete)}</span>
          </div>
        )}
        {despesas > 0 && (
          <div className="flex justify-between">
            <span className="text-fg-muted font-semibold">Outras Despesas:</span>
            <span className="font-mono text-fg-secondary">{formatCurrencyBRL(despesas)}</span>
          </div>
        )}
        <div className="border-t border-border/60 pt-2 flex justify-between">
          <span className="font-bold text-fg-primary">Total da Compra:</span>
          <span className="font-mono font-bold text-amber-600 dark:text-amber-400">
            {formatCurrencyBRL(total)}
          </span>
        </div>
      </div>
    </div>
  );
}
