'use client';

import * as React from 'react';
import {
  X,
  Clock,
  User,
  Building2,
  Phone,
  Wrench,
  MessageSquare,
  ArrowRightLeft,
  Trash2,
  Pencil,
  Save,
  CheckCircle2,
  Loader2,
  ShoppingBag,
  Printer,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils/cn';
import { format, formatDistanceToNow } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { imprimirOSConcluidaPdf } from '@/lib/ordens-servico/impressao-os';
import type { OSComHistorico, StatusOS, TipoServico, PrioridadeOS } from './types';
import {
  STATUS_CONFIG,
  TIPO_SERVICO_LABELS,
  PRIORIDADE_CONFIG,
} from './types';

interface OSDetailSheetProps {
  isOpen: boolean;
  os: OSComHistorico | null;
  onClose: () => void;
  onChangeStatus?: (novoStatus: StatusOS) => void;
  onSaveSolucao?: (osId: string, solucaoAplicada: string) => Promise<{ success: boolean; error?: string }>;
  onGerarPreVenda?: (os: OSComHistorico) => void;
  onEdit?: (os: OSComHistorico) => void;
  onDelete?: (os: OSComHistorico) => void;
}

export function OSDetailSheet({
  isOpen,
  os,
  onClose,
  onChangeStatus,
  onSaveSolucao,
  onGerarPreVenda,
  onEdit,
  onDelete,
}: OSDetailSheetProps) {
  const [solucaoText, setSolucaoText] = React.useState('');
  const [isSavingSolucao, setIsSavingSolucao] = React.useState(false);

  React.useEffect(() => {
    setSolucaoText(os?.solucaoAplicada || '');
  }, [os?.id, os?.solucaoAplicada]);

  if (!isOpen || !os) return null;

  const canEditSolucao = os.status !== 'FECHADO' && os.status !== 'CANCELADO';
  const hasSolucaoChanges = solucaoText.trim() !== (os.solucaoAplicada || '').trim();

  const handleSaveSolucao = async () => {
    if (!onSaveSolucao) return;
    setIsSavingSolucao(true);
    try {
      await onSaveSolucao(os.id, solucaoText);
    } finally {
      setIsSavingSolucao(false);
    }
  };

  const statusConfig = STATUS_CONFIG[os.status as StatusOS];
  const prioridadeConfig = PRIORIDADE_CONFIG[os.prioridade as PrioridadeOS];
  const tipoLabel = TIPO_SERVICO_LABELS[os.tipoServico as TipoServico];

  // Determinar ações permitidas
  const TRANSICOES: Record<StatusOS, StatusOS[]> = {
    ABERTO: ['EM_ANDAMENTO', 'CANCELADO'],
    EM_ANDAMENTO: ['AGUARDANDO_CLIENTE', 'CONCLUIDO', 'CANCELADO'],
    AGUARDANDO_CLIENTE: ['EM_ANDAMENTO', 'CONCLUIDO', 'CANCELADO'],
    CONCLUIDO: ['EM_ANDAMENTO', 'CANCELADO'],
    FECHADO: ['CONCLUIDO'],
    CANCELADO: [],
  };

  const transicoesPermitidas = TRANSICOES[os.status as StatusOS] || [];

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/30 backdrop-blur-sm animate-in fade-in duration-200"
        onClick={onClose}
      />

      {/* Sheet */}
      <div className="relative w-full max-w-lg bg-surface border-l border-border shadow-2xl animate-in slide-in-from-right duration-300 overflow-y-auto">
        <div className="p-5 space-y-5">
          {/* Header */}
          <div className="flex items-start justify-between">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <span className="text-xs font-bold text-fg-muted">
                  OS #{os.numero}
                </span>
                <span
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold',
                    statusConfig.badgeBg,
                    statusConfig.badgeText,
                  )}
                >
                  {statusConfig.label}
                </span>
                <span
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[9px] font-bold',
                    prioridadeConfig.color,
                  )}
                >
                  <span className={cn('h-1.5 w-1.5 rounded-full', prioridadeConfig.dotColor)} />
                  {prioridadeConfig.label}
                </span>
              </div>
              <h2 className="text-tgph-4 font-bold text-fg-primary leading-snug">
                {os.titulo}
              </h2>
            </div>
            <div className="flex items-center gap-1">
              {onEdit && (
                <button
                  type="button"
                  onClick={() => onEdit(os)}
                  className="p-1.5 rounded-3 hover:bg-brand-100 text-fg-muted hover:text-amber-500 transition-colors cursor-pointer"
                  title="Editar OS"
                >
                  <Pencil size={16} />
                </button>
              )}
              {onDelete && (
                <button
                  type="button"
                  onClick={() => onDelete(os)}
                  className="p-1.5 rounded-3 hover:bg-rose-500/10 text-fg-muted hover:text-rose-600 transition-colors cursor-pointer"
                  title="Excluir OS"
                >
                  <Trash2 size={16} />
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-3 hover:bg-brand-100 text-fg-muted hover:text-fg-primary transition-colors cursor-pointer"
                title="Fechar"
              >
                <X size={18} />
              </button>
            </div>
          </div>

          {/* Info Cards */}
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-3 border border-border/60 bg-brand-50/30 p-3">
              <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-fg-muted mb-1">
                <Wrench size={11} /> Tipo
              </div>
              <span className="text-xs font-semibold text-fg-primary">{tipoLabel}</span>
            </div>
            <div className="rounded-3 border border-border/60 bg-brand-50/30 p-3">
              <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-fg-muted mb-1">
                <Clock size={11} /> Abertura
              </div>
              <span className="text-xs font-semibold text-fg-primary">
                {format(new Date(os.dataAbertura), "dd/MM/yy 'às' HH:mm", { locale: ptBR })}
              </span>
            </div>
            {os.clienteNome && (
              <div className="rounded-3 border border-border/60 bg-brand-50/30 p-3">
                <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-fg-muted mb-1">
                  <Building2 size={11} /> Cliente
                </div>
                <span className="text-xs font-semibold text-fg-primary">{os.clienteNome}</span>
              </div>
            )}
            {os.tecnicoNome && (
              <div className="rounded-3 border border-border/60 bg-brand-50/30 p-3">
                <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-fg-muted mb-1">
                  <User size={11} /> Técnico
                </div>
                <span className="text-xs font-semibold text-fg-primary">{os.tecnicoNome}</span>
              </div>
            )}
            {os.contatoNome && (
              <div className="rounded-3 border border-border/60 bg-brand-50/30 p-3">
                <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-fg-muted mb-1">
                  <Phone size={11} /> Contato
                </div>
                <span className="text-xs font-semibold text-fg-primary">
                  {os.contatoNome} {os.contatoTelefone && `· ${os.contatoTelefone}`}
                </span>
              </div>
            )}
          </div>

          {/* Descrição */}
          {os.descricao && (
            <div>
              <h4 className="text-[11px] font-bold uppercase tracking-wider text-fg-muted mb-1.5">
                Descrição
              </h4>
              <p className="text-xs text-fg-secondary leading-relaxed whitespace-pre-wrap rounded-3 border border-border/50 bg-brand-50/20 p-3">
                {os.descricao}
              </p>
            </div>
          )}

          {/* Solução da OS */}
          {canEditSolucao && onSaveSolucao ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-fg-muted">
                  <CheckCircle2 size={12} className="text-emerald-600 dark:text-emerald-400" />
                  Solução da OS
                </h4>
                {os.solucaoAplicada && !hasSolucaoChanges && (
                  <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                    Preenchida
                  </span>
                )}
              </div>
              <textarea
                value={solucaoText}
                onChange={(e) => setSolucaoText(e.target.value)}
                placeholder="Informe a solução técnica aplicada neste atendimento..."
                rows={3}
                disabled={isSavingSolucao}
                className="w-full rounded-3 border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-xs text-fg-primary placeholder:text-fg-muted/60 outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500/50 transition-all resize-none"
              />
              <div className="flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  onClick={handleSaveSolucao}
                  disabled={isSavingSolucao || !hasSolucaoChanges}
                  className="gap-1.5 text-[11px] h-8 cursor-pointer bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  {isSavingSolucao ? (
                    <>
                      <Loader2 size={12} className="animate-spin" />
                      Salvando...
                    </>
                  ) : (
                    <>
                      <Save size={12} />
                      Salvar Solução
                    </>
                  )}
                </Button>
              </div>
            </div>
          ) : (
            os.solucaoAplicada && (
              <div>
                <h4 className="text-[11px] font-bold uppercase tracking-wider text-fg-muted mb-1.5">
                  Solução Aplicada
                </h4>
                <p className="text-xs text-fg-secondary leading-relaxed whitespace-pre-wrap rounded-3 border border-emerald-500/20 bg-emerald-500/5 p-3">
                  {os.solucaoAplicada}
                </p>
              </div>
            )
          )}

          {/* Observações Internas */}
          {os.observacoesInternas && (
            <div>
              <h4 className="text-[11px] font-bold uppercase tracking-wider text-fg-muted mb-1.5">
                Observações Internas
              </h4>
              <p className="text-xs text-fg-secondary leading-relaxed whitespace-pre-wrap rounded-3 border border-border/50 bg-brand-50/20 p-3">
                {os.observacoesInternas}
              </p>
            </div>
          )}

          {/* Ações de Status e Comercial */}
          {((transicoesPermitidas.length > 0 && onChangeStatus) ||
            (os.status === 'CONCLUIDO')) && (
            <div>
              <h4 className="text-[11px] font-bold uppercase tracking-wider text-fg-muted mb-2">
                Ações
              </h4>
              <div className="flex flex-wrap gap-2">
                {os.status === 'CONCLUIDO' && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => imprimirOSConcluidaPdf(os)}
                    className="gap-1.5 text-[11px] cursor-pointer border-sky-500/30 text-sky-700 dark:text-sky-300 hover:bg-sky-500/10 hover:border-sky-500/50"
                    title="Imprimir Detalhes da OS em PDF"
                  >
                    <Printer size={13} />
                    Imprimir OS (PDF)
                  </Button>
                )}

                {os.status === 'CONCLUIDO' && onGerarPreVenda && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => onGerarPreVenda(os)}
                    className="gap-1.5 text-[11px] cursor-pointer bg-accent-9 hover:bg-accent-9/90 text-white"
                  >
                    <ShoppingBag size={13} />
                    Gerar Pré-Venda
                  </Button>
                )}

                {onChangeStatus &&
                  transicoesPermitidas.map((status) => {
                    const config = STATUS_CONFIG[status];
                    return (
                      <Button
                        key={status}
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => onChangeStatus(status)}
                        className={cn(
                          'gap-1.5 text-[11px] cursor-pointer',
                          status === 'CANCELADO' && 'border-rose-500/30 text-rose-600 hover:bg-rose-500/10',
                        )}
                      >
                        <ArrowRightLeft size={12} />
                        {config.label}
                      </Button>
                    );
                  })}
              </div>
            </div>
          )}

          {/* Histórico de Status */}
          {os.historico && os.historico.length > 0 && (
            <div>
              <h4 className="text-[11px] font-bold uppercase tracking-wider text-fg-muted mb-2">
                Histórico de Status
              </h4>
              <div className="space-y-2">
                {os.historico.map((h) => {
                  const novoConfig = STATUS_CONFIG[h.statusNovo as StatusOS];
                  return (
                    <div
                      key={h.id}
                      className="flex items-start gap-2.5 rounded-3 border border-border/40 bg-brand-50/20 p-2.5"
                    >
                      <div className={cn('mt-0.5 h-2 w-2 rounded-full shrink-0', novoConfig ? 'bg-current ' + novoConfig.color : 'bg-slate-400')} />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          {h.statusAnterior && (
                            <>
                              <span className="text-[10px] font-semibold text-fg-muted">
                                {STATUS_CONFIG[h.statusAnterior as StatusOS]?.label || h.statusAnterior}
                              </span>
                              <span className="text-[10px] text-fg-muted">→</span>
                            </>
                          )}
                          <span className={cn('text-[10px] font-bold', novoConfig?.badgeText)}>
                            {novoConfig?.label || h.statusNovo}
                          </span>
                        </div>
                        {h.observacao && (
                          <p className="text-[11px] text-fg-muted mt-0.5 line-clamp-2">
                            {h.observacao}
                          </p>
                        )}
                        <div className="flex items-center gap-2 mt-1 text-[10px] text-fg-muted/70">
                          <span>{h.userName || 'Sistema'}</span>
                          <span>·</span>
                          <span>
                            {formatDistanceToNow(new Date(h.createdAt), {
                              addSuffix: true,
                              locale: ptBR,
                            })}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
