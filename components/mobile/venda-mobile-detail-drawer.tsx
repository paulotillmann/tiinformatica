'use client';

import { useState, useEffect } from 'react';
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
} from 'lucide-react';
import type { VendaRow, VendaComItens, StatusVenda } from '@/components/vendas/types';
import { getVendaByIdAction, updateStatusVendaAction } from '@/app/actions/vendas';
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
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [vendaFull, setVendaFull] = useState<VendaComItens | null>(null);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [motivoCancelamento, setMotivoCancelamento] = useState('');

  useEffect(() => {
    if (isOpen && venda?.id) {
      setLoadingDetails(true);
      getVendaByIdAction(venda.id)
        .then((res) => {
          if (res.success && res.data) {
            setVendaFull(res.data);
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
      setMotivoCancelamento('');
    }
  }, [isOpen, venda?.id]);

  if (!isOpen || !venda) return null;

  async function handleStatusChange(novoStatus: StatusVenda, motivo?: string) {
    if (!venda) return;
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

  const dataEmissaoStr = venda.dataEmissao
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
            <span className="text-xs font-semibold uppercase tracking-wider text-sky-700 dark:text-sky-300">
              {venda.tipo === 'ORCAMENTO' ? 'Orçamento' : venda.tipo === 'PRE_VENDA' ? 'Pré-venda' : 'Venda'}
            </span>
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
          {/* Status & Valor Header Banner */}
          <div className="rounded-2xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-[#050811] p-4 flex items-center justify-between">
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-400 dark:text-zinc-400 block">
                Valor Total
              </span>
              <span className="text-xl font-extrabold text-slate-900 dark:text-[#00e5ff]">
                {formatCurrency(venda.valorTotal)}
              </span>
            </div>

            <div className="text-right">
              <span className="text-[10px] uppercase font-bold text-slate-400 dark:text-zinc-400 block mb-0.5">
                Status
              </span>
              <span className="inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1 rounded-full bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-300 border border-sky-200 dark:border-sky-500/30">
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
                Itens da Venda ({vendaFull?.itens.length ?? venda.itensCount ?? 0})
              </h3>
            </div>

            {loadingDetails ? (
              <div className="py-6 flex flex-col items-center justify-center text-slate-400 dark:text-zinc-400 space-y-2">
                <Loader2 className="h-5 w-5 animate-spin text-sky-600 dark:text-[#00e5ff]" />
                <span className="text-xs">Carregando itens...</span>
              </div>
            ) : vendaFull?.itens && vendaFull.itens.length > 0 ? (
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
            )}
          </div>

          {/* Resumo Financeiro & Pagamento */}
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#050811] border border-slate-200 dark:border-zinc-800/80 space-y-2 text-xs">
            <div className="flex items-center gap-1.5 text-xs font-bold text-sky-700 dark:text-sky-300 mb-1">
              <CreditCard className="h-4 w-4 text-sky-600 dark:text-[#00e5ff]" />
              <span>Condições & Pagamento</span>
            </div>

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

            <div className="pt-2 border-t border-slate-200 dark:border-zinc-800 space-y-1 text-slate-500 dark:text-zinc-400">
              <div className="flex justify-between">
                <span>Subtotal:</span>
                <span>{formatCurrency(venda.subtotal || venda.valorTotal)}</span>
              </div>

              {venda.descontoValor && parseFloat(String(venda.descontoValor)) > 0 && (
                <div className="flex justify-between text-rose-600 dark:text-rose-400">
                  <span>Desconto:</span>
                  <span>- {formatCurrency(venda.descontoValor)}</span>
                </div>
              )}

              {venda.valorFrete && parseFloat(String(venda.valorFrete)) > 0 && (
                <div className="flex justify-between">
                  <span>Frete:</span>
                  <span>+ {formatCurrency(venda.valorFrete)}</span>
                </div>
              )}

              <div className="flex justify-between pt-1 border-t border-slate-200/60 dark:border-zinc-800/60 font-bold text-sm text-slate-900 dark:text-[#00e5ff]">
                <span>Total:</span>
                <span>{formatCurrency(venda.valorTotal)}</span>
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
          {venda.observacoes && (
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#050811] border border-slate-200 dark:border-zinc-800/80 space-y-1 text-xs">
              <span className="text-[10px] font-bold text-slate-400 uppercase">Observações:</span>
              <p className="text-slate-700 dark:text-zinc-300">{venda.observacoes}</p>
            </div>
          )}
        </div>

        {/* Drawer Footer com Ações de Status e Impressão */}
        <div className="p-4 pb-[max(env(safe-area-inset-bottom),16px)] bg-slate-50 dark:bg-[#050811] border-t border-slate-200 dark:border-zinc-800/80 space-y-2.5">
          {/* Botão de Destaque: Imprimir Recibo */}
          <button
            type="button"
            onClick={handlePrintPdf}
            disabled={loadingDetails || !vendaFull}
            className="w-full flex items-center justify-center gap-2 py-3 px-3 rounded-xl bg-gradient-to-r from-[#00e5ff] via-[#38bdf8] to-[#0284c7] font-bold text-black text-xs shadow-md active:scale-98 disabled:opacity-50 cursor-pointer"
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
                  disabled={loadingStatus}
                  onClick={() => handleStatusChange('APROVADA')}
                  className="flex-1 flex items-center justify-center gap-1.5 py-3 px-3 rounded-xl bg-sky-50 border border-sky-200 text-sky-700 dark:bg-sky-500/20 dark:border-sky-500/40 dark:text-sky-300 font-bold text-xs active:scale-95 disabled:opacity-50 cursor-pointer shadow-xs"
                >
                  <CheckCircle2 className="h-4 w-4 text-sky-600 dark:text-sky-400" />
                  <span>Aprovar</span>
                </button>

                <button
                  disabled={loadingStatus}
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
