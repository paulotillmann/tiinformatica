// Selos da tela /nfe. A situação é a que o servidor devolve (derivada pela
// mesma regra das Edge Functions); aqui só se escolhe texto, cor e ícone.

import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  HelpCircle,
  Loader2,
  Send,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import type { SituacaoNfe } from '@/lib/fiscal/nfe-status';
import type { StatusNfe } from '@/db/schema/fiscal';
import { cn } from '@/lib/utils/cn';

type Tom = 'sucesso' | 'atencao' | 'perigo' | 'info' | 'neutro';

const TONS: Record<Tom, string> = {
  sucesso: 'bg-success-bg text-success border-success/30',
  atencao: 'bg-warning-bg text-warning border-warning/40',
  perigo: 'bg-danger-bg text-danger border-danger/30',
  info: 'bg-info-bg text-info border-info/30',
  neutro: 'bg-brand-100 text-fg-secondary border-border',
};

export const SITUACOES: Record<SituacaoNfe, { rotulo: string; tom: Tom; icone: LucideIcon; descricao: string }> = {
  AGUARDANDO_ENVIO: { rotulo: 'Aguardando envio', tom: 'info', icone: Clock, descricao: 'Documento criado, ainda não enviado à Notaas.' },
  EM_PROCESSAMENTO_OU_CONCILIACAO: { rotulo: 'Envio em processamento', tom: 'info', icone: Loader2, descricao: 'O envio à Notaas está em andamento.' },
  CONCILIACAO_NECESSARIA: { rotulo: 'Conciliação necessária', tom: 'atencao', icone: AlertTriangle, descricao: 'Sem confirmação da Notaas; precisa ser conciliada.' },
  NA_FILA_NOTAAS: { rotulo: 'Na fila da Notaas', tom: 'info', icone: Send, descricao: 'A Notaas recebeu e vai enviar à SEFAZ.' },
  PROCESSANDO_SEFAZ: { rotulo: 'Processando na SEFAZ', tom: 'info', icone: Loader2, descricao: 'A SEFAZ está processando a nota.' },
  AUTORIZADA: { rotulo: 'Autorizada', tom: 'sucesso', icone: CheckCircle2, descricao: 'NF-e autorizada pela SEFAZ.' },
  ERRO_CONFIRMADO: { rotulo: 'Erro', tom: 'perigo', icone: XCircle, descricao: 'A tentativa terminou em erro.' },
  CANCELADA: { rotulo: 'Cancelada', tom: 'neutro', icone: Ban, descricao: 'NF-e cancelada.' },
  INUTILIZADA: { rotulo: 'Inutilizada', tom: 'neutro', icone: Ban, descricao: 'Numeração inutilizada.' },
};

export const STATUS_ROTULO: Record<StatusNfe, string> = {
  submitting: 'Enviando',
  queued: 'Na fila',
  processing: 'Processando',
  issued: 'Autorizada',
  error: 'Erro',
  cancelled: 'Cancelada',
  inutilized: 'Inutilizada',
};

const base = 'inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold';

export function SeloSituacao({ situacao, className }: { situacao: SituacaoNfe; className?: string }) {
  const s = SITUACOES[situacao];
  const Icone = s.icone;
  return (
    <span className={cn(base, TONS[s.tom], className)} title={s.descricao} data-situacao={situacao}>
      <Icone size={12} aria-hidden="true" />
      {s.rotulo}
    </span>
  );
}

/** Marca de envio incerto (campo do servidor), exibida junto da situação. */
export function SeloEnvioIncerto() {
  return (
    <span className={cn(base, TONS.atencao)} data-selo="envio-incerto">
      <HelpCircle size={12} aria-hidden="true" />
      Envio incerto
    </span>
  );
}

export function SeloStatus({ status }: { status: StatusNfe }) {
  return (
    <span className="font-mono text-xs text-fg-muted" title="Status técnico do documento">
      {STATUS_ROTULO[status]}
    </span>
  );
}
