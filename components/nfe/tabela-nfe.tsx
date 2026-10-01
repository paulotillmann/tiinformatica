'use client';

// Lista de NF-e (uma linha por venda, com a última tentativa). Filtra no
// navegador o que o servidor já carregou — o mesmo padrão das outras telas.
// Desktop: tabela; telas menores: cartões.

import * as React from 'react';
import { ChevronLeft, ChevronRight, FileText, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { LinhaPainelNfe } from '@/lib/fiscal/nfe-painel';
import type { SituacaoNfe } from '@/lib/fiscal/nfe-status';
import type { StatusNfe } from '@/db/schema/fiscal';
import { SITUACOES, STATUS_ROTULO, SeloEnvioIncerto, SeloSituacao } from './situacao';
import { chaveEmBlocos, dataHora, moeda, numeroSerie, numeroVenda } from './formato';

const POR_PAGINA = 20;

export interface FiltrosNfe {
  busca: string;
  status: StatusNfe | '';
  situacao: SituacaoNfe | '';
  de: string;
  ate: string;
}
export const FILTROS_VAZIOS: FiltrosNfe = { busca: '', status: '', situacao: '', de: '', ate: '' };

/** Aplica os filtros da tela (só exibição). */
export function filtraLinhas(linhas: LinhaPainelNfe[], f: FiltrosNfe): LinhaPainelNfe[] {
  const termo = f.busca.trim().toLowerCase();
  return linhas.filter((l) => {
    if (termo) {
      const alvo = `${l.vendaNumero ?? ''} ${l.clienteNome ?? ''} ${l.atual.numero ?? ''}`.toLowerCase();
      if (!alvo.includes(termo)) return false;
    }
    if (f.status && l.atual.status !== f.status) return false;
    if (f.situacao && l.atual.situacao !== f.situacao) return false;
    const dia = l.atual.criadoEm.slice(0, 10);
    if (f.de && dia < f.de) return false;
    if (f.ate && dia > f.ate) return false;
    return true;
  });
}

const campo = 'h-9 rounded-3 border border-border bg-surface px-3 text-xs text-fg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-9/40';

interface Props {
  linhas: LinhaPainelNfe[];
  carregando: boolean;
  onAbrir: (vendaId: string) => void;
}

export function TabelaNfe({ linhas, carregando, onAbrir }: Props) {
  const [filtros, setFiltros] = React.useState<FiltrosNfe>(FILTROS_VAZIOS);
  const [pagina, setPagina] = React.useState(1);
  const filtradas = React.useMemo(() => filtraLinhas(linhas, filtros), [linhas, filtros]);
  const paginas = Math.max(1, Math.ceil(filtradas.length / POR_PAGINA));
  const atual = Math.min(pagina, paginas);
  const visiveis = filtradas.slice((atual - 1) * POR_PAGINA, atual * POR_PAGINA);
  const temFiltro = JSON.stringify(filtros) !== JSON.stringify(FILTROS_VAZIOS);
  const muda = <K extends keyof FiltrosNfe>(k: K, v: FiltrosNfe[K]) => {
    setFiltros((f) => ({ ...f, [k]: v }));
    setPagina(1);
  };

  return (
    <div className="space-y-3">
      {/* Filtros */}
      <div role="search" aria-label="Filtros de NF-e" className="grid grid-cols-1 gap-2 rounded-4 border border-border/80 bg-surface p-3 shadow-xs sm:grid-cols-2 lg:grid-cols-[minmax(14rem,1fr)_auto_auto_auto_auto_auto]">
        <div className="relative">
          <Search size={14} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-muted" />
          <Input
            aria-label="Buscar por venda ou cliente"
            placeholder="Buscar por venda, cliente ou número da NF-e"
            className="h-9 pl-9 text-xs"
            value={filtros.busca}
            onChange={(e) => muda('busca', e.target.value)}
          />
        </div>
        <select aria-label="Filtrar por status" className={campo} value={filtros.status} onChange={(e) => muda('status', e.target.value as FiltrosNfe['status'])}>
          <option value="">Todos os status</option>
          {(Object.keys(STATUS_ROTULO) as StatusNfe[]).map((s) => <option key={s} value={s}>{STATUS_ROTULO[s]}</option>)}
        </select>
        <select aria-label="Filtrar por situação" className={campo} value={filtros.situacao} onChange={(e) => muda('situacao', e.target.value as FiltrosNfe['situacao'])}>
          <option value="">Todas as situações</option>
          {(Object.keys(SITUACOES) as SituacaoNfe[]).map((s) => <option key={s} value={s}>{SITUACOES[s].rotulo}</option>)}
        </select>
        <input type="date" aria-label="Criadas a partir de" className={campo} value={filtros.de} onChange={(e) => muda('de', e.target.value)} />
        <input type="date" aria-label="Criadas até" className={campo} value={filtros.ate} onChange={(e) => muda('ate', e.target.value)} />
        <Button variant="outline" size="sm" className="h-9 gap-1 text-xs" disabled={!temFiltro} onClick={() => { setFiltros(FILTROS_VAZIOS); setPagina(1); }}>
          <X size={14} aria-hidden="true" />
          Limpar
        </Button>
      </div>

      {carregando ? (
        <div className="rounded-5 border border-border/80 bg-surface p-10 text-center text-sm text-fg-muted shadow-1" role="status">Carregando NF-e…</div>
      ) : linhas.length === 0 ? (
        <EstadoVazio />
      ) : filtradas.length === 0 ? (
        <div className="rounded-5 border border-border/80 bg-surface p-10 text-center text-sm text-fg-muted shadow-1" role="status">
          Nenhuma NF-e corresponde aos filtros.
        </div>
      ) : (
        <>
          {/* Desktop */}
          <div className="hidden overflow-hidden rounded-5 border border-border/80 bg-surface shadow-1 lg:block" data-layout="tabela">
            <table className="w-full text-left text-xs">
              <caption className="sr-only">NF-e por venda (última tentativa)</caption>
              <thead className="border-b border-border bg-brand-100/60 text-[11px] font-bold uppercase tracking-wider text-fg-muted">
                <tr>
                  <th scope="col" className="px-4 py-3">Venda</th>
                  <th scope="col" className="px-4 py-3">Cliente</th>
                  <th scope="col" className="px-4 py-3">Criada em</th>
                  <th scope="col" className="px-4 py-3 text-right">Valor</th>
                  <th scope="col" className="px-4 py-3">NF-e / Série</th>
                  <th scope="col" className="px-4 py-3">Situação</th>
                  <th scope="col" className="px-4 py-3">Atualizada</th>
                  <th scope="col" className="px-4 py-3 text-right"><span className="sr-only">Ações</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {visiveis.map((l) => (
                  <tr key={l.vendaId} className="transition-colors hover:bg-brand-100/40" data-venda={l.vendaId}>
                    <td className="px-4 py-3">
                      <p className="font-bold text-fg-primary">{numeroVenda(l.vendaNumero)}</p>
                      <p className="text-[11px] text-fg-muted">Tentativa {l.atual.tentativa}{l.quantidadeTentativas > 1 ? ` de ${l.quantidadeTentativas}` : ''}</p>
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-semibold text-fg-primary">{l.clienteNome ?? '—'}</p>
                      <p className="font-mono text-[11px] text-fg-muted">{l.clienteDocumento ?? '—'}</p>
                    </td>
                    <td className="px-4 py-3 text-fg-secondary">{dataHora(l.atual.criadoEm)}</td>
                    <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-fg-primary">{moeda(l.atual.valorTotal)}</td>
                    <td className="px-4 py-3">
                      <p className="font-mono text-fg-primary">{numeroSerie(l.atual.numero, l.atual.serie)}</p>
                      {l.atual.chaveAcesso && <p className="max-w-[14rem] truncate font-mono text-[10px] text-fg-muted" title={chaveEmBlocos(l.atual.chaveAcesso)}>{chaveEmBlocos(l.atual.chaveAcesso)}</p>}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1">
                        <SeloSituacao situacao={l.atual.situacao} />
                        {l.atual.envioIncerto && <SeloEnvioIncerto />}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-fg-muted">{dataHora(l.atual.atualizadoEm)}</td>
                    <td className="px-4 py-3 text-right">
                      <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => onAbrir(l.vendaId)} aria-label={`Ver detalhes da NF-e da ${numeroVenda(l.vendaNumero)}`}>
                        Detalhes
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Tablet / celular */}
          <ul className="space-y-2 lg:hidden" data-layout="cartoes" aria-label="NF-e por venda">
            {visiveis.map((l) => (
              <li key={l.vendaId}>
                <button
                  type="button"
                  onClick={() => onAbrir(l.vendaId)}
                  className="w-full rounded-4 border border-border/80 bg-surface p-4 text-left shadow-1 transition-colors hover:bg-brand-100/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-9/40"
                  aria-label={`Ver detalhes da NF-e da ${numeroVenda(l.vendaNumero)}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-fg-primary">{numeroVenda(l.vendaNumero)}</p>
                      <p className="truncate text-xs text-fg-secondary">{l.clienteNome ?? '—'}</p>
                    </div>
                    <p className="font-mono text-sm font-semibold tabular-nums text-fg-primary">{moeda(l.atual.valorTotal)}</p>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-1">
                    <SeloSituacao situacao={l.atual.situacao} />
                    {l.atual.envioIncerto && <SeloEnvioIncerto />}
                    <span className="text-[11px] text-fg-muted">· NF-e {numeroSerie(l.atual.numero, l.atual.serie)}</span>
                  </div>
                </button>
              </li>
            ))}
          </ul>

          {paginas > 1 && (
            <nav aria-label="Paginação" className="flex items-center justify-between text-xs text-fg-muted">
              <span>{filtradas.length} NF-e · página {atual} de {paginas}</span>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" disabled={atual <= 1} onClick={() => setPagina(atual - 1)} aria-label="Página anterior"><ChevronLeft size={14} aria-hidden="true" /></Button>
                <Button variant="outline" size="sm" disabled={atual >= paginas} onClick={() => setPagina(atual + 1)} aria-label="Próxima página"><ChevronRight size={14} aria-hidden="true" /></Button>
              </div>
            </nav>
          )}
        </>
      )}
    </div>
  );
}

function EstadoVazio() {
  return (
    <div className="flex flex-col items-center rounded-5 border border-dashed border-border bg-surface px-6 py-14 text-center shadow-1" data-estado="vazio">
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-brand-100 text-fg-muted">
        <FileText size={22} aria-hidden="true" />
      </div>
      <p className="mt-3 font-display text-tgph-4 font-bold text-fg-primary">Nenhuma NF-e emitida até o momento.</p>
      <p className="mt-1 max-w-md text-sm text-fg-muted">As notas aparecerão aqui após a preparação e emissão das vendas.</p>
    </div>
  );
}
