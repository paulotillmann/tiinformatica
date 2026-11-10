// Indicadores do topo da tela /nfe: contagens que o servidor calcula sobre os
// documentos reais (última tentativa de cada venda) e a situação da
// configuração fiscal. Sem documento, o correto é 0.

import { AlertTriangle, CheckCircle2, FileText, Loader2, ShieldCheck, ShieldQuestion, XCircle } from 'lucide-react';
import type { ConfiguracaoFiscalVisao, IndicadoresNfe } from '@/lib/fiscal/nfe-painel';
import { data } from './formato';

function Cartao({ rotulo, valor, icone, destaque }: { rotulo: string; valor: string | number; icone: React.ReactNode; destaque?: string }) {
  return (
    <div className="rounded-5 border border-border/80 bg-surface p-4 shadow-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-fg-muted">{rotulo}</span>
        <span aria-hidden="true" className="text-fg-muted">{icone}</span>
      </div>
      <p className={`mt-1 font-display text-xl font-bold tabular-nums ${destaque ?? 'text-fg-primary'}`}>{valor}</p>
    </div>
  );
}

export function IndicadoresNfeCards({ indicadores, carregando }: { indicadores: IndicadoresNfe | null; carregando: boolean }) {
  const v = (n: number | undefined) => (carregando || n === undefined ? '…' : n);
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5" aria-label="Indicadores de NF-e" role="region">
      <Cartao rotulo="Total de NF-e" valor={v(indicadores?.total)} icone={<FileText size={16} />} />
      <Cartao rotulo="Autorizadas" valor={v(indicadores?.autorizadas)} icone={<CheckCircle2 size={16} />} destaque="text-success" />
      <Cartao rotulo="Em processamento" valor={v(indicadores?.emProcessamento)} icone={<Loader2 size={16} />} destaque="text-info" />
      <Cartao rotulo="Com erro" valor={v(indicadores?.comErro)} icone={<XCircle size={16} />} destaque="text-danger" />
      <Cartao rotulo="Conciliação necessária" valor={v(indicadores?.conciliacaoNecessaria)} icone={<AlertTriangle size={16} />} destaque="text-warning" />
    </div>
  );
}

/** Situação da configuração fiscal: só leitura (quem valida é a primeira NF-e autorizada). */
export function SeloConfiguracaoFiscal({ configuracao }: { configuracao: ConfiguracaoFiscalVisao | null }) {
  if (!configuracao) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-danger/30 bg-danger-bg px-3 py-1 text-xs font-semibold text-danger">
        <ShieldQuestion size={14} aria-hidden="true" />
        Configuração fiscal ausente
      </span>
    );
  }
  const ambiente = configuracao.ambiente === 'homologacao' ? 'Homologação' : 'Produção';
  return configuracao.validada ? (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-success/30 bg-success-bg px-3 py-1 text-xs font-semibold text-success" title={`Validada em ${data(configuracao.validadaEm)}`}>
      <ShieldCheck size={14} aria-hidden="true" />
      Configuração fiscal validada · {ambiente}
    </span>
  ) : (
    <span
      className="inline-flex items-center gap-1.5 rounded-full border border-warning/40 bg-warning-bg px-3 py-1 text-xs font-semibold text-warning"
      title="A configuração só é validada quando a primeira NF-e do ambiente atual for autorizada."
    >
      <ShieldQuestion size={14} aria-hidden="true" />
      Configuração fiscal não validada · {ambiente}
    </span>
  );
}
