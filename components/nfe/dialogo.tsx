'use client';

// Diálogo acessível da tela /nfe (Radix Dialog, já dependência do projeto):
// foco preso dentro, Esc fecha, foco volta ao botão de origem, título e
// descrição ligados por aria. `ocupado` impede fechar no meio de uma ação.

import * as React from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils/cn';

interface DialogoProps {
  aberto: boolean;
  onFechar: () => void;
  titulo: string;
  descricao?: React.ReactNode;
  icone?: React.ReactNode;
  /** 'centro' (modal) ou 'lateral' (painel de detalhe à direita). */
  forma?: 'centro' | 'lateral';
  largura?: 'md' | 'lg' | 'xl';
  ocupado?: boolean;
  rodape?: React.ReactNode;
  children: React.ReactNode;
}

const LARGURAS = { md: 'sm:max-w-md', lg: 'sm:max-w-2xl', xl: 'sm:max-w-3xl' };

export function Dialogo({ aberto, onFechar, titulo, descricao, icone, forma = 'centro', largura = 'md', ocupado = false, rodape, children }: DialogoProps) {
  const fechar = (abrir: boolean) => {
    if (!abrir && !ocupado) onFechar();
  };
  return (
    <Dialog.Root open={aberto} onOpenChange={fechar}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm motion-safe:animate-in motion-safe:fade-in" />
        <Dialog.Content
          onEscapeKeyDown={(e) => { if (ocupado) e.preventDefault(); }}
          onPointerDownOutside={(e) => { if (ocupado) e.preventDefault(); }}
          className={cn(
            'fixed z-50 flex flex-col border border-border/80 bg-surface shadow-2xl focus:outline-none',
            forma === 'centro'
              ? cn('left-1/2 top-1/2 max-h-[92vh] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-5', LARGURAS[largura])
              : cn('inset-y-0 right-0 h-full w-full sm:rounded-l-5', LARGURAS[largura === 'md' ? 'lg' : largura]),
          )}
        >
          <div className="flex items-start gap-3 border-b border-border/60 p-5">
            {icone && <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-3 bg-brand-100">{icone}</div>}
            <div className="min-w-0 flex-1">
              <Dialog.Title className="font-display text-tgph-4 font-bold text-fg-primary">{titulo}</Dialog.Title>
              {descricao ? (
                <Dialog.Description className="mt-0.5 text-xs text-fg-muted">{descricao}</Dialog.Description>
              ) : (
                <Dialog.Description className="sr-only">{titulo}</Dialog.Description>
              )}
            </div>
            <Dialog.Close
              disabled={ocupado}
              aria-label="Fechar"
              className="rounded-2 p-1 text-fg-muted transition-colors hover:bg-brand-100 hover:text-fg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-9/40 disabled:opacity-50"
            >
              <X size={16} aria-hidden="true" />
            </Dialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-5">{children}</div>
          {rodape && <div className="flex flex-col-reverse gap-2 border-t border-border/60 p-4 sm:flex-row sm:justify-end">{rodape}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Aviso destacado dentro de diálogos e do detalhe. */
export function Alerta({ tom, titulo, children, icone }: { tom: 'atencao' | 'perigo' | 'info' | 'sucesso'; titulo: string; children?: React.ReactNode; icone?: React.ReactNode }) {
  const cores = {
    atencao: 'border-warning/40 bg-warning-bg text-warning',
    perigo: 'border-danger/30 bg-danger-bg text-danger',
    info: 'border-info/30 bg-info-bg text-info',
    sucesso: 'border-success/30 bg-success-bg text-success',
  }[tom];
  return (
    <div role={tom === 'perigo' || tom === 'atencao' ? 'alert' : 'status'} className={cn('rounded-3 border p-3', cores)}>
      <p className="flex items-center gap-1.5 text-sm font-bold">
        {icone}
        {titulo}
      </p>
      {children && <div className="mt-1 text-xs text-fg-secondary">{children}</div>}
    </div>
  );
}

/** Spinner de botão (identificável por leitor de tela). */
export function Carregando({ rotulo = 'Carregando' }: { rotulo?: string }) {
  return (
    <span role="status" aria-label={rotulo} className="inline-block h-4 w-4 rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin" />
  );
}
