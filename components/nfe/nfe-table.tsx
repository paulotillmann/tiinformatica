'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Receipt,
  Plus,
  Search,
  Filter,
  Download,
  FileCheck2,
  AlertTriangle,
  RefreshCw,
  ExternalLink,
  CheckCircle2,
  X,
} from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import { urlFiscalSegura } from '@/lib/utils/url-fiscal';
import { PageHeader } from '@/components/layout/page-header';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from '@/lib/toast';
import {
  cancelarNfeAction,
  reemitirNfeAction,
} from '@/app/actions/notas-fiscais';
import {
  STATUS_NFE_VISUAL,
  formatarChaveAcesso,
  formatarMoeda,
  type NotaFiscalRow,
  type StatusNfe,
  type StatusVisual,
} from '@/components/nfe/types';

export interface NfeTableProps {
  notas: NotaFiscalRow[];
  /**
   * Mensagem de falha da consulta. `null` significa "a consulta funcionou";
   * lista vazia com `erro` preenchido NUNCA pode ser apresentada como
   * "nenhuma nota emitida" (C29).
   */
  erro?: string | null;
}

const MOTIVO_MINIMO = 15;

/** Estados em que a nota ainda depende de um retorno assíncrono da SEFAZ (§12). */
const AGUARDANDO_SEFAZ: ReadonlySet<StatusNfe> = new Set<StatusNfe>([
  'NFE_REQUESTED',
  'NFE_PROCESSING',
  'NFE_CANCEL_REQUESTED',
]);

const VARIANTE_CLASSE: Record<StatusVisual['variante'], string> = {
  sucesso: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  processando: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  erro: 'bg-rose-500/10 text-rose-600 dark:text-rose-400',
  neutro: 'bg-gray-500/10 text-gray-600 dark:text-gray-400',
};

const VARIANTE_ICONE: Record<StatusVisual['variante'], React.ElementType> = {
  sucesso: CheckCircle2,
  processando: RefreshCw,
  erro: AlertTriangle,
  neutro: FileCheck2,
};

function formatarDataHora(data: Date | string | null): string {
  if (!data) return '—';
  const d = new Date(data);
  if (Number.isNaN(d.getTime())) return '—';
  return (
    d.toLocaleDateString('pt-BR') +
    ' ' +
    d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  );
}

function rotuloNumero(nota: NotaFiscalRow): string {
  if (!nota.numero) return `Interna #${String(nota.codigo).padStart(4, '0')}`;
  return `NF-e ${nota.numero}${nota.serie ? ` / ${nota.serie}` : ''}`;
}

export function NfeTable({ notas, erro = null }: NfeTableProps) {
  const router = useRouter();
  const [search, setSearch] = React.useState('');
  const [statusFiltro, setStatusFiltro] = React.useState<StatusNfe | 'todos'>(
    'todos',
  );
  const [filtroAberto, setFiltroAberto] = React.useState(false);
  const [notaParaCancelar, setNotaParaCancelar] =
    React.useState<NotaFiscalRow | null>(null);
  /**
   * Notas com reemissão em voo, **por id**.
   *
   * Conjunto, e não um slot único, pela mesma razão de `erroReemissao`: a tela
   * lista N linhas e o operador dispara uma enquanto a outra ainda está no ar.
   * Com um slot só, `setReemitindoId('B')` reabilitaria o botão de A com a
   * requisição de A ainda voando, e um segundo clique em A mandaria um segundo
   * `reemitirNfe` para a MESMA nota — o backend passa de novo por
   * `podeTransicionar` porque a primeira escrita local ainda não aconteceu.
   *
   * Essa janela de requisição duplicada é o risco residual que a Tarefa 7
   * aceitou (C25/C27) **na premissa de que exige duas falhas em sequência**.
   * Deixar a UI torná-la alcançável por clique comum invalidaria a premissa da
   * aceitação, e a Tarefa 9 ainda não verificou como o Base ERP reage a um
   * `invoiceReissue` repetido para o mesmo pedido.
   */
  const [reemitindoIds, setReemitindoIds] = React.useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  /**
   * Falha da última tentativa de reemissão, **por nota** (`notaId → mensagem`).
   *
   * Não vai só para o toast: o toast expira em 4s (`lib/toast.tsx`) e levaria
   * embora o motivo da recusa do Base ERP — que é exatamente o texto que o
   * operador precisa ter à vista enquanto corrige o cadastro. Sumir em 4s é
   * truncar pelo tempo em vez de pelo caractere. O aviso de uma nota some só
   * quando o operador fecha AQUELA nota ou tenta AQUELA nota de novo — nunca
   * por causa de uma ação em outra linha.
   *
   * É mapa, e não um slot único, justamente por isso: a tela lista dezenas de
   * notas e ter mais de uma rejeitada ao mesmo tempo é corriqueiro. Com um
   * slot só, reemitir a nota B apagaria da tela o motivo de rejeição da nota
   * A, que é precisamente o texto que este painel existe para preservar.
   */
  const [erroReemissao, setErroReemissao] = React.useState<
    Record<string, string>
  >({});

  /** Remove o aviso de UMA nota, sem tocar no das demais. */
  const limparErroReemissao = React.useCallback((notaId: string) => {
    setErroReemissao((atual) => {
      if (!(notaId in atual)) return atual;
      const proximo = { ...atual };
      delete proximo[notaId];
      return proximo;
    });
  }, []);

  const filtroRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!filtroAberto) return;
    const handler = (e: MouseEvent) => {
      if (filtroRef.current && !filtroRef.current.contains(e.target as Node)) {
        setFiltroAberto(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [filtroAberto]);

  const notasFiltradas = React.useMemo(() => {
    const termo = search.toLowerCase().trim();
    return notas.filter((n) => {
      const combinaStatus = statusFiltro === 'todos' || n.status === statusFiltro;
      if (!combinaStatus) return false;
      if (!termo) return true;
      return (
        (n.numero ?? '').toLowerCase().includes(termo) ||
        (n.clienteNome ?? '').toLowerCase().includes(termo) ||
        (n.protocolo ?? '').includes(termo) ||
        (n.chaveAcesso ?? '').includes(termo.replace(/\D/g, '')) ||
        String(n.vendaNumero ?? '').includes(termo) ||
        String(n.codigo).includes(termo)
      );
    });
  }, [notas, search, statusFiltro]);

  // KPIs derivados das notas reais — nada de número inventado na tela.
  const resumo = React.useMemo(() => {
    const agora = new Date();
    let autorizadasMes = 0;
    let valorFaturado = 0;
    let aguardando = 0;
    let rejeitadas = 0;

    for (const n of notas) {
      if (n.status === 'NFE_AUTHORIZED') {
        valorFaturado += Number(n.valorTotal) || 0;
        const ref = n.authorizedAt ? new Date(n.authorizedAt) : null;
        if (
          ref &&
          ref.getMonth() === agora.getMonth() &&
          ref.getFullYear() === agora.getFullYear()
        ) {
          autorizadasMes += 1;
        }
      }
      if (AGUARDANDO_SEFAZ.has(n.status)) aguardando += 1;
      if (n.status === 'NFE_ERROR') rejeitadas += 1;
    }

    return { autorizadasMes, valorFaturado, aguardando, rejeitadas };
  }, [notas]);

  // I-3: "disponível" significa BAIXÁVEL. Uma URL que não passa na guarda de
  // esquema nunca vai virar download — contá-la aqui só produziria um botão
  // que promete um arquivo que não existe.
  const xmlsDisponiveis = React.useMemo(
    () => notasFiltradas.filter((n) => urlFiscalSegura(n.xmlUrl) !== null),
    [notasFiltradas],
  );

  const baixarXmlsEmLote = () => {
    // Um anchor por arquivo, espaçados, porque os XMLs moram no Base ERP e
    // não há endpoint local de pacote. Sem `window.open`: popup é bloqueado.
    xmlsDisponiveis.forEach((n, i) => {
      window.setTimeout(() => {
        const href = urlFiscalSegura(n.xmlUrl);
        if (!href) return;
        const a = document.createElement('a');
        a.href = href;
        a.download = `${n.chaveAcesso ?? n.codigo}.xml`;
        a.rel = 'noreferrer';
        document.body.appendChild(a);
        a.click();
        a.remove();
      }, i * 300);
    });
  };

  const handleReemitir = async (nota: NotaFiscalRow) => {
    // Segunda barreira, além do `disabled` do botão: nunca duas requisições
    // de reemissão em voo para a mesma nota.
    if (reemitindoIds.has(nota.id)) return;
    setReemitindoIds((atual) => new Set(atual).add(nota.id));
    // Só o aviso DESTA nota: a tentativa não diz nada sobre as outras linhas.
    limparErroReemissao(nota.id);
    try {
      const resultado = await reemitirNfeAction(nota.id);
      if (resultado.success) {
        // A reemissão foi ACEITA — não foi autorizada. Quem autoriza é a
        // SEFAZ, e esse retorno só chega pelo webhook (§12).
        toast.success('Reemissão enviada', {
          description:
            'A nota voltou para a fila da SEFAZ. O status é atualizado quando o retorno chegar.',
        });
        router.refresh();
      } else {
        // A mensagem INTEIRA fica na linha da nota, sem prazo para sumir —
        // ela carrega o motivo da recusa do Base ERP, que é o que o operador
        // usa para corrigir o cadastro. O toast é só o aviso imediato e
        // aponta para onde o texto completo está.
        const mensagem = resultado.error ?? 'Erro ao reemitir a nota fiscal.';
        setErroReemissao((atual) => ({ ...atual, [nota.id]: mensagem }));
        toast.error('Não foi possível reemitir', {
          description: 'Veja o motivo na linha da nota.',
        });
      }
    } finally {
      // Libera só ESTA nota: a conclusão de uma reemissão não diz nada sobre
      // as outras que ainda possam estar no ar.
      setReemitindoIds((atual) => {
        if (!atual.has(nota.id)) return atual;
        const proximo = new Set(atual);
        proximo.delete(nota.id);
        return proximo;
      });
    }
  };

  const listaVazia = notasFiltradas.length === 0;
  const temFiltroAtivo = search.trim() !== '' || statusFiltro !== 'todos';

  return (
    <div className="space-y-4 sm:space-y-4.5 animate-in fade-in duration-300">
      <PageHeader
        title="Emissão NF-e & Fiscal"
        subtitle="Gerenciamento e emissão de notas fiscais eletrônicas, cupons fiscais e MDF-e"
        icon={Receipt}
        badge="NF-e modelo 55"
        badgeVariant="emerald"
        breadcrumbs={[
          { label: 'Início', href: '/dashboard' },
          { label: 'Vendas' },
          { label: 'Emissão NF-e' },
        ]}
        actions={
          <Button asChild className="gap-2">
            <Link href="/pre-venda">
              <Plus size={16} />
              <span>Emitir Nova NF-e</span>
            </Link>
          </Button>
        }
      />

      {/* Summary Cards */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
        <div className="rounded-5 border border-border/80 bg-surface p-4 shadow-1">
          <span className="text-tgph-1 text-fg-muted font-medium">Notas Emitidas (Mês)</span>
          <div className="flex items-baseline gap-2 mt-1">
            <span className="font-display text-tgph-6 font-bold text-fg-primary tabular-nums">
              {resumo.autorizadasMes} NF-e
            </span>
            <span className="text-[11px] font-semibold text-emerald-600 bg-emerald-500/10 px-2 py-0.5 rounded-full">
              autorizadas na SEFAZ
            </span>
          </div>
        </div>
        <div className="rounded-5 border border-border/80 bg-surface p-4 shadow-1">
          <span className="text-tgph-1 text-fg-muted font-medium">Valor Total Faturado</span>
          <div className="flex items-baseline gap-2 mt-1">
            <span className="font-display text-tgph-6 font-bold text-fg-primary tabular-nums">
              {formatarMoeda(resumo.valorFaturado)}
            </span>
            <span className="text-[11px] font-semibold text-fg-muted">base de cálculo fiscal</span>
          </div>
        </div>
        <div className="rounded-5 border border-border/80 bg-surface p-4 shadow-1">
          <span className="text-tgph-1 text-fg-muted font-medium">Notas na fila da SEFAZ</span>
          <div className="flex items-baseline gap-2 mt-1">
            <span
              className={cn(
                'font-display text-tgph-6 font-bold tabular-nums',
                resumo.aguardando > 0 ? 'text-amber-600' : 'text-fg-primary',
              )}
            >
              {resumo.aguardando}
            </span>
            <span
              className={cn(
                'text-[11px] font-semibold px-2 py-0.5 rounded-full',
                resumo.rejeitadas > 0
                  ? 'text-rose-600 bg-rose-500/10'
                  : 'text-fg-muted',
              )}
            >
              {resumo.rejeitadas > 0
                ? `${resumo.rejeitadas} rejeitada${resumo.rejeitadas > 1 ? 's' : ''}`
                : 'nenhuma rejeição'}
            </span>
          </div>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-3 rounded-4 bg-surface p-3 border border-border/80 shadow-xs">
        <div className="relative w-full sm:w-80">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-muted" />
          <Input
            placeholder="Buscar por número da nota, cliente ou protocolo..."
            className="pl-9 h-9 text-xs"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
          <div className="relative" ref={filtroRef}>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 text-xs text-fg-secondary"
              onClick={() => setFiltroAberto((v) => !v)}
              aria-expanded={filtroAberto}
            >
              <Filter size={14} />
              <span>
                {statusFiltro === 'todos'
                  ? 'Filtrar por status'
                  : STATUS_NFE_VISUAL[statusFiltro].rotulo}
              </span>
            </Button>
            {filtroAberto && (
              <div className="absolute right-0 z-50 mt-1 w-56 rounded-3 border border-border bg-surface shadow-2 py-1 animate-in fade-in zoom-in-95 duration-100">
                <button
                  type="button"
                  onClick={() => {
                    setStatusFiltro('todos');
                    setFiltroAberto(false);
                  }}
                  className="w-full text-left px-3 py-2 text-xs text-fg-primary hover:bg-brand-100 transition-colors cursor-pointer"
                >
                  Todos os status
                </button>
                <div className="border-t border-border/60 my-1" />
                {(Object.keys(STATUS_NFE_VISUAL) as StatusNfe[]).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => {
                      setStatusFiltro(s);
                      setFiltroAberto(false);
                    }}
                    className={cn(
                      'w-full text-left px-3 py-2 text-xs transition-colors cursor-pointer hover:bg-brand-100',
                      statusFiltro === s
                        ? 'text-accent-9 font-semibold'
                        : 'text-fg-primary',
                    )}
                  >
                    {STATUS_NFE_VISUAL[s].rotulo}
                  </button>
                ))}
              </div>
            )}
          </div>
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5 text-xs text-fg-secondary"
            onClick={baixarXmlsEmLote}
            disabled={xmlsDisponiveis.length === 0}
            title={
              xmlsDisponiveis.length === 0
                ? 'Nenhum XML disponível nas notas listadas'
                : `Baixar ${xmlsDisponiveis.length} XML(s)`
            }
          >
            <Download size={14} />
            <span>Baixar XMLs em Lote</span>
          </Button>
        </div>
      </div>

      {/* Invoices Table */}
      <div className="rounded-5 border border-border/80 bg-surface shadow-1 overflow-hidden">
        {erro ? (
          /**
           * C29 — Estado de ERRO, deliberadamente distinto do estado vazio:
           * moldura e ícone de alerta em rosa (o vazio é neutro), a mensagem
           * do backend na íntegra e uma nova tentativa que é um ato explícito
           * do operador. Dizer "nenhuma nota emitida ainda" quando a consulta
           * falhou faria o operador acreditar que não há nota fiscal no
           * sistema — sobre dado fiscal, esse erro é grave.
           */
          <div className="flex flex-col items-center justify-center gap-3 px-6 py-14 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-4 bg-rose-500/10 text-rose-600">
              <AlertTriangle size={22} />
            </div>
            <h3 className="font-display text-tgph-4 font-bold text-rose-600">
              Erro ao carregar as notas fiscais
            </h3>
            <p className="max-w-xl text-xs text-fg-secondary whitespace-pre-line break-words">
              {erro}
            </p>
            <p className="max-w-xl text-[11px] text-fg-muted">
              Esta lista não pôde ser lida — ela não significa que não existam notas
              emitidas. Nenhuma emissão foi disparada por esta tela.
            </p>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 text-xs mt-1"
              onClick={() => router.refresh()}
            >
              <RefreshCw size={14} />
              <span>Tentar novamente</span>
            </Button>
          </div>
        ) : listaVazia ? (
          <div className="flex flex-col items-center justify-center gap-3 px-6 py-14 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-4 bg-brand-100 text-fg-muted">
              <FileCheck2 size={22} />
            </div>
            {temFiltroAtivo ? (
              <>
                <p className="text-xs text-fg-secondary">
                  Nenhuma nota corresponde à busca ou ao filtro aplicado.
                </p>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-xs"
                  onClick={() => {
                    setSearch('');
                    setStatusFiltro('todos');
                  }}
                >
                  Limpar filtros
                </Button>
              </>
            ) : (
              <p className="max-w-md text-xs text-fg-secondary">
                Nenhuma nota emitida ainda. Emita a primeira a partir de uma venda
                aprovada.
              </p>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[9pt] uppercase">
              <thead className="bg-brand-100/60 border-b border-border text-fg-muted font-bold uppercase tracking-wider text-[9pt]">
                <tr>
                  <th className="px-5 py-3">Número / Série</th>
                  <th className="px-4 py-3">Destinatário</th>
                  <th className="px-4 py-3">Data / Hora Emissão</th>
                  <th className="px-4 py-3 text-right">Valor Total</th>
                  <th className="px-4 py-3">Protocolo de Autorização</th>
                  <th className="px-4 py-3 text-center">Status SEFAZ</th>
                  <th className="px-4 py-3 text-center">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {notasFiltradas.map((nota) => {
                  const visual = STATUS_NFE_VISUAL[nota.status];
                  const IconeStatus = VARIANTE_ICONE[visual.variante];
                  const aguardando = AGUARDANDO_SEFAZ.has(nota.status);
                  const autorizada = nota.status === 'NFE_AUTHORIZED';
                  const rejeitada = nota.status === 'NFE_ERROR';
                  const falhaReemissao = erroReemissao[nota.id];
                  const reemitindoEstaNota = reemitindoIds.has(nota.id);

                  return (
                    <React.Fragment key={nota.id}>
                      <tr className="hover:bg-brand-100/40 transition-colors">
                        <td className="px-5 py-3 font-bold font-mono text-fg-primary text-[9pt] uppercase">
                          <div className="flex items-center gap-2">
                            <div
                              className={cn(
                                'flex h-6.5 w-6.5 items-center justify-center rounded-2 shrink-0',
                                VARIANTE_CLASSE[visual.variante],
                              )}
                            >
                              <FileCheck2 size={13} />
                            </div>
                            <div className="flex flex-col">
                              <span>{rotuloNumero(nota)}</span>
                              {nota.vendaNumero !== null && (
                                <span className="text-[8pt] font-normal normal-case text-fg-muted">
                                  Venda #{String(nota.vendaNumero).padStart(4, '0')}
                                </span>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3 font-bold text-fg-primary text-[9pt] uppercase">
                          {nota.clienteNome || '—'}
                        </td>
                        <td className="px-4 py-3 text-fg-muted text-[9pt] uppercase">
                          {formatarDataHora(nota.authorizedAt ?? nota.createdAt)}
                        </td>
                        <td className="px-4 py-3 text-right font-bold text-fg-primary text-[9pt] uppercase tabular-nums">
                          {formatarMoeda(nota.valorTotal)}
                        </td>
                        <td className="px-4 py-3 font-mono text-fg-secondary text-[9pt] uppercase">
                          <div className="flex flex-col gap-0.5">
                            <span>{nota.protocolo || '—'}</span>
                            {nota.chaveAcesso && (
                              <span className="text-[7.5pt] text-fg-muted tracking-tight">
                                {formatarChaveAcesso(nota.chaveAcesso)}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <div className="flex flex-col items-center gap-1">
                            <span
                              className={cn(
                                'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[9pt] font-bold lowercase',
                                VARIANTE_CLASSE[visual.variante],
                              )}
                            >
                              <IconeStatus
                                size={11}
                                className={cn(aguardando && 'motion-safe:animate-spin')}
                              />
                              {visual.rotulo}
                            </span>
                            {aguardando && (
                              <span className="text-[7.5pt] normal-case text-fg-muted">
                                Aguardando retorno da SEFAZ
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <div className="flex items-center justify-center gap-1">
                            {/* I-3: defesa em profundidade. A extração do
                                webhook já recusa esquema fora de http(s), mas
                                notas gravadas antes dessa guarda podem ter uma
                                URL suja persistida — e React não sanitiza
                                `href`. */}
                            {autorizada && urlFiscalSegura(nota.danfeUrl) && (
                              <a
                                href={urlFiscalSegura(nota.danfeUrl)!}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 h-7 px-2 rounded-2 text-[9pt] font-bold uppercase text-accent-9 hover:bg-accent-9/10 transition-colors"
                              >
                                <ExternalLink size={12} />
                                <span>DANFE</span>
                              </a>
                            )}
                            {autorizada && urlFiscalSegura(nota.xmlUrl) && (
                              <a
                                href={urlFiscalSegura(nota.xmlUrl)!}
                                target="_blank"
                                rel="noreferrer"
                                download
                                className="inline-flex items-center gap-1 h-7 px-2 rounded-2 text-[9pt] font-bold uppercase text-fg-secondary hover:bg-brand-100 transition-colors"
                              >
                                <Download size={12} />
                                <span>XML</span>
                              </a>
                            )}
                            {autorizada && (
                              <button
                                type="button"
                                onClick={() => setNotaParaCancelar(nota)}
                                className="inline-flex items-center gap-1 h-7 px-2 rounded-2 text-[9pt] font-bold uppercase text-rose-600 hover:bg-rose-500/10 transition-colors cursor-pointer"
                              >
                                <X size={12} />
                                <span>Cancelar</span>
                              </button>
                            )}
                            {rejeitada && (
                              <button
                                type="button"
                                onClick={() => handleReemitir(nota)}
                                disabled={reemitindoEstaNota}
                                className="inline-flex items-center gap-1 h-7 px-2 rounded-2 text-[9pt] font-bold uppercase text-accent-9 hover:bg-accent-9/10 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                              >
                                <RefreshCw
                                  size={12}
                                  className={cn(
                                    reemitindoEstaNota &&
                                      'motion-safe:animate-spin',
                                  )}
                                />
                                <span>Reemitir</span>
                              </button>
                            )}
                            {!autorizada && !rejeitada && (
                              <span className="text-[8pt] normal-case text-fg-muted">
                                sem ação disponível
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>

                      {rejeitada && (nota.erroMensagem || falhaReemissao) && (
                          <tr className="bg-rose-500/5">
                            <td colSpan={7} className="px-5 pb-3 pt-0">
                              <div className="space-y-2">
                                {nota.erroMensagem && (
                                  <div className="flex items-start gap-2 rounded-3 border border-rose-500/30 bg-rose-500/10 p-2.5">
                                    <AlertTriangle
                                      size={13}
                                      className="mt-0.5 shrink-0 text-rose-600"
                                    />
                                    {/* Mensagem INTEIRA: é o motivo da rejeição do
                                        Base ERP e o que guia a correção do cadastro. */}
                                    <p className="text-[8pt] normal-case leading-relaxed text-rose-600 whitespace-pre-line break-words">
                                      {nota.erroMensagem}
                                    </p>
                                  </div>
                                )}

                                {falhaReemissao && (
                                  <div className="flex items-start gap-2 rounded-3 border border-amber-500/40 bg-amber-500/10 p-2.5">
                                    <AlertTriangle
                                      size={13}
                                      className="mt-0.5 shrink-0 text-amber-700 dark:text-amber-400"
                                    />
                                    <div className="flex-1 min-w-0">
                                      <p className="text-[8pt] normal-case font-bold text-amber-700 dark:text-amber-400">
                                        A reemissão não foi aceita
                                      </p>
                                      <p className="text-[8pt] normal-case leading-relaxed text-amber-700 dark:text-amber-400 whitespace-pre-line break-words">
                                        {falhaReemissao}
                                      </p>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        limparErroReemissao(nota.id)
                                      }
                                      aria-label="Fechar aviso de falha na reemissão"
                                      className="shrink-0 p-0.5 rounded-2 text-amber-700 dark:text-amber-400 hover:bg-amber-500/20 transition-colors cursor-pointer"
                                    >
                                      <X size={12} />
                                    </button>
                                  </div>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <CancelarNfeModal
        nota={notaParaCancelar}
        onClose={() => setNotaParaCancelar(null)}
        onCancelado={() => router.refresh()}
      />
    </div>
  );
}

// ── Modal de cancelamento ────────────────────────────────────────────────────

interface CancelarNfeModalProps {
  nota: NotaFiscalRow | null;
  onClose: () => void;
  onCancelado: () => void;
}

function CancelarNfeModal({ nota, onClose, onCancelado }: CancelarNfeModalProps) {
  const [motivo, setMotivo] = React.useState('');
  const [enviando, setEnviando] = React.useState(false);
  const [erro, setErro] = React.useState('');

  React.useEffect(() => {
    if (nota) {
      setMotivo('');
      setErro('');
    }
  }, [nota]);

  if (!nota) return null;

  const restante = MOTIVO_MINIMO - motivo.trim().length;
  const motivoValido = restante <= 0;

  const confirmar = async () => {
    if (!motivoValido || enviando) return;
    setErro('');
    setEnviando(true);
    try {
      const resultado = await cancelarNfeAction(nota.id, motivo.trim());
      if (resultado.success) {
        // "Enviado", nunca "cancelado": a confirmação definitiva depende de um
        // retorno que o webhook ainda não sabe interpretar (Tarefa 9).
        toast.success('Cancelamento enviado à SEFAZ', {
          description:
            'A nota fica como "Cancelamento enviado" até a confirmação chegar. Não emita outra nota para esta venda enquanto isso.',
        });
        onCancelado();
        onClose();
      } else {
        // Sem reenvio automático: uma nova tentativa é sempre um ato do
        // operador, porque o pedido pode já ter sido aceito lá fora.
        setErro(resultado.error ?? 'Erro ao cancelar a nota fiscal.');
      }
    } finally {
      setEnviando(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div
        className="absolute inset-0 bg-black/50 backdrop-blur-sm"
        onClick={enviando ? undefined : onClose}
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="cancelar-nfe-titulo"
        className="relative z-10 w-full max-w-md mx-4 rounded-5 border border-border/80 bg-surface p-6 shadow-3 animate-in fade-in zoom-in-95 duration-200"
      >
        <button
          type="button"
          onClick={onClose}
          disabled={enviando}
          aria-label="Fechar"
          className="absolute top-4 right-4 p-1 rounded-2 text-fg-muted hover:text-fg-primary hover:bg-brand-100 transition-colors cursor-pointer disabled:opacity-50"
        >
          <X size={16} />
        </button>

        <div className="flex items-center gap-3 mb-4">
          <div className="flex h-10 w-10 items-center justify-center rounded-3 bg-rose-500/10">
            <AlertTriangle size={20} className="text-rose-600" />
          </div>
          <div>
            <h3
              id="cancelar-nfe-titulo"
              className="font-display text-tgph-4 font-bold text-fg-primary"
            >
              Cancelar NF-e
            </h3>
            <p className="text-xs text-fg-muted">
              {rotuloNumero(nota)} — {nota.clienteNome || 'Sem destinatário'}
            </p>
          </div>
        </div>

        <div className="rounded-3 border border-amber-500/30 bg-amber-500/10 p-3 mb-4">
          <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
            O cancelamento é enviado à SEFAZ e a nota fica como
            &quot;Cancelamento enviado&quot; até a confirmação chegar. O motivo
            informado vai para o documento fiscal e não pode ser alterado depois.
          </p>
        </div>

        {erro && (
          <div className="rounded-3 border border-rose-500/40 bg-rose-500/15 p-3 mb-4 animate-in fade-in">
            <p className="text-xs font-bold text-rose-600 whitespace-pre-line break-words">
              {erro}
            </p>
          </div>
        )}

        <div className="space-y-2 mb-5">
          <label
            htmlFor="motivo-cancelamento"
            className="text-xs font-semibold text-fg-secondary block"
          >
            Motivo do Cancelamento *
          </label>
          <textarea
            id="motivo-cancelamento"
            value={motivo}
            onChange={(e) => {
              setMotivo(e.target.value);
              if (erro) setErro('');
            }}
            placeholder="Descreva o motivo do cancelamento da nota fiscal..."
            rows={3}
            maxLength={255}
            className="w-full rounded-3 border border-border bg-surface px-3 py-2 text-xs text-fg-primary placeholder:text-fg-muted focus:ring-2 focus:ring-accent-9/30 focus:border-accent-9 transition-colors resize-none"
          />
          <div className="flex items-center justify-between text-[11px]">
            <span className={motivoValido ? 'text-fg-muted' : 'text-amber-600'}>
              {motivoValido
                ? 'Mínimo de 15 caracteres atingido.'
                : `Faltam ${restante} caractere${restante > 1 ? 's' : ''} para o mínimo de ${MOTIVO_MINIMO}.`}
            </span>
            <span className="text-fg-muted tabular-nums">
              {motivo.trim().length}/255
            </span>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <Button
            type="button"
            onClick={confirmar}
            disabled={!motivoValido || enviando}
            className="gap-2 flex-1 bg-rose-600 hover:bg-rose-700 text-white"
          >
            {enviando ? (
              <RefreshCw size={16} className="motion-safe:animate-spin" />
            ) : (
              <X size={16} />
            )}
            <span>Enviar Cancelamento</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={enviando}
            className="flex-1"
          >
            Voltar
          </Button>
        </div>
      </div>
    </div>
  );
}
