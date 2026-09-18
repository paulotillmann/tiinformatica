'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Receipt, AlertTriangle, RefreshCw, X } from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import { Button } from '@/components/ui/button';
import { toast } from '@/lib/toast';
import { emitirNfeAction } from '@/app/actions/notas-fiscais';

export interface EmitirNfeButtonProps {
  vendaId: string;
  vendaNumero: number | null;
  /** Variante compacta (ícone só), para a coluna de ações da tabela de vendas. */
  compact?: boolean;
  className?: string;
}

/**
 * Dispara a emissão da NF-e de uma venda.
 *
 * Duas regras moldam esta UI:
 *
 * 1. A emissão é IRREVERSÍVEL — nota autorizada só sai por cancelamento
 *    formal na SEFAZ. Por isso o clique passa por um modal de confirmação.
 * 2. A emissão é ASSÍNCRONA (§12) — o sucesso da action significa que o Base
 *    ERP ACEITOU o pedido, não que a SEFAZ autorizou a nota. O texto de
 *    sucesso nunca afirma autorização e nunca promete prazo; quem move o
 *    status é o webhook.
 *
 * Em nenhum caminho de erro a action é redisparada automaticamente: uma nova
 * tentativa é sempre um ato explícito do operador, porque a primeira pode ter
 * sido aceita do lado do Base ERP.
 */
export function EmitirNfeButton({
  vendaId,
  vendaNumero,
  compact = false,
  className,
}: EmitirNfeButtonProps) {
  const router = useRouter();
  const [aberto, setAberto] = React.useState(false);
  const [enviando, setEnviando] = React.useState(false);
  const [erro, setErro] = React.useState('');

  const rotuloVenda =
    vendaNumero !== null ? `Venda #${String(vendaNumero).padStart(4, '0')}` : 'esta venda';

  const abrir = () => {
    setErro('');
    setAberto(true);
  };

  const fechar = () => {
    if (enviando) return;
    setAberto(false);
  };

  const confirmar = async () => {
    if (enviando) return;
    setErro('');
    setEnviando(true);
    try {
      const resultado = await emitirNfeAction(vendaId);
      if (resultado.success) {
        toast.success('Emissão enviada ao Base ERP', {
          description:
            'A nota entrou na fila da SEFAZ. O status é atualizado nesta tela quando o retorno chegar — acompanhe em Emissão NF-e.',
        });
        setAberto(false);
        router.refresh();
      } else {
        // Mensagem exibida na íntegra: ela carrega o motivo da recusa do Base
        // ERP (cadastro do cliente, do produto, tributação) — é com ela que o
        // operador corrige o problema.
        setErro(resultado.error ?? 'Erro ao emitir a NF-e.');
        toast.error('Não foi possível emitir a NF-e', {
          description: resultado.error,
        });
      }
    } finally {
      setEnviando(false);
    }
  };

  return (
    <>
      {compact ? (
        <button
          type="button"
          onClick={abrir}
          title="Emitir NF-e"
          aria-label="Emitir NF-e"
          className={cn(
            'p-1.5 rounded-2 hover:bg-emerald-500/10 text-fg-muted hover:text-emerald-600 transition-colors cursor-pointer',
            className,
          )}
        >
          <Receipt size={14} />
        </button>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={abrir}
          className={cn('gap-1.5 text-xs', className)}
        >
          <Receipt size={14} />
          <span>Emitir NF-e</span>
        </Button>
      )}

      {aberto && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div
            className="absolute inset-0 bg-black/50 backdrop-blur-sm"
            onClick={fechar}
          />

          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="emitir-nfe-titulo"
            className="relative z-10 w-full max-w-md mx-4 rounded-5 border border-border/80 bg-surface p-6 shadow-3 animate-in fade-in zoom-in-95 duration-200"
          >
            <button
              type="button"
              onClick={fechar}
              disabled={enviando}
              aria-label="Fechar"
              className="absolute top-4 right-4 p-1 rounded-2 text-fg-muted hover:text-fg-primary hover:bg-brand-100 transition-colors cursor-pointer disabled:opacity-50"
            >
              <X size={16} />
            </button>

            <div className="flex items-center gap-3 mb-4">
              <div className="flex h-10 w-10 items-center justify-center rounded-3 bg-emerald-500/10">
                <Receipt size={20} className="text-emerald-600" />
              </div>
              <div>
                <h3
                  id="emitir-nfe-titulo"
                  className="font-display text-tgph-4 font-bold text-fg-primary"
                >
                  Emitir NF-e
                </h3>
                <p className="text-xs text-fg-muted">{rotuloVenda}</p>
              </div>
            </div>

            <div className="rounded-3 border border-amber-500/30 bg-amber-500/10 p-3 mb-4">
              <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
                <AlertTriangle size={13} className="inline mr-1" />
                A emissão é irreversível: uma nota autorizada só sai do ar por
                cancelamento formal na SEFAZ. Confira os itens e o cadastro do
                cliente antes de continuar.
              </p>
            </div>

            <p className="text-xs text-fg-secondary mb-4">
              A nota entra na fila da SEFAZ e o status é atualizado quando o
              retorno chegar. Não emita de novo enquanto a nota estiver aguardando.
            </p>

            {erro && (
              <div className="rounded-3 border border-rose-500/40 bg-rose-500/15 p-3 mb-4 animate-in fade-in">
                <p className="text-xs font-bold text-rose-600 whitespace-pre-line break-words">
                  {erro}
                </p>
              </div>
            )}

            <div className="flex items-center gap-3">
              <Button
                type="button"
                onClick={confirmar}
                disabled={enviando}
                className="gap-2 flex-1"
              >
                {enviando ? (
                  <RefreshCw size={16} className="motion-safe:animate-spin" />
                ) : (
                  <Receipt size={16} />
                )}
                <span>{enviando ? 'Enviando...' : 'Confirmar Emissão'}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={fechar}
                disabled={enviando}
                className="flex-1"
              >
                Voltar
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
