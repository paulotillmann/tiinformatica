'use client';

// Preparar ≠ emitir. Escolher a venda chama prepararNfe (só leitura: nada é
// gravado). A prévia mostra resumo, bloqueios e avisos como o servidor os
// devolveu. O botão de emitir só fica disponível quando o servidor diz que a
// emissão é possível — e a action confere tudo de novo ao emitir.
//
// PRODUÇÃO (Etapa 9): a prévia mostra o ambiente em destaque e o botão só
// libera depois que a pessoa marca que entende que a NF-e tem valor fiscal.
// O ambiente visto vai para o servidor (ambienteConfirmado), que recusa se
// não for o da configuração ativa.

import * as React from 'react';
import { AlertTriangle, ArrowLeft, FilePlus2, Search, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { emitirNfeHomologacao, listarVendasParaNfe, prepararNfe } from '@/app/actions/nfe';
import type { PreparacaoNfeVisao, VendaElegivelNfe } from '@/lib/fiscal/nfe-painel';
import { Alerta, Carregando, Dialogo } from './dialogo';
import { ListaPendencias } from './pendencias';
import { SeloSituacao } from './situacao';
import { data, moeda, numeroVenda } from './formato';

interface Props {
  aberto: boolean;
  onFechar: () => void;
  /** Depois de uma emissão aceita pelo servidor: atualizar a lista e abrir o detalhe. */
  onEmitida: (vendaId: string) => void;
}

const FALHA_GENERICA = 'Não foi possível concluir agora. Tente novamente em instantes.';

export function PreparacaoDialogo({ aberto, onFechar, onEmitida }: Props) {
  const [vendas, setVendas] = React.useState<VendaElegivelNfe[] | null>(null);
  const [busca, setBusca] = React.useState('');
  const [previa, setPrevia] = React.useState<PreparacaoNfeVisao | null>(null);
  const [preparando, setPreparando] = React.useState<string | null>(null);
  const [emitindo, setEmitindo] = React.useState(false);
  const [erro, setErro] = React.useState<string | null>(null);
  const [producaoConfirmada, setProducaoConfirmada] = React.useState(false);

  // Montado só enquanto aberto: o estado nasce limpo a cada abertura.
  React.useEffect(() => {
    let vivo = true;
    listarVendasParaNfe()
      .then((r) => { if (vivo) { if (r.success) setVendas(r.data); else { setVendas([]); setErro(r.error); } } })
      .catch(() => { if (vivo) { setVendas([]); setErro(FALHA_GENERICA); } });
    return () => { vivo = false; };
  }, []);

  const preparar = async (vendaId: string) => {
    if (preparando) return;
    setPreparando(vendaId);
    setErro(null);
    setProducaoConfirmada(false);
    try {
      const r = await prepararNfe(vendaId);
      if (r.success) setPrevia(r.data);
      else setErro(r.error);
    } catch {
      setErro(FALHA_GENERICA);
    } finally {
      setPreparando(null);
    }
  };

  const producao = previa?.ambiente === 'producao';
  const podeEmitir = !!previa?.payloadHash && previa.emissao.permitido && (!producao || producaoConfirmada);

  const emitir = async () => {
    if (!previa?.payloadHash || !podeEmitir || emitindo) return;
    setEmitindo(true);
    setErro(null);
    try {
      const r = await emitirNfeHomologacao(previa.venda.id, previa.payloadHash, previa.ambiente ?? undefined);
      if (r.success) onEmitida(previa.venda.id);
      else setErro(r.error);
    } catch {
      setErro(FALHA_GENERICA);
    } finally {
      setEmitindo(false);
    }
  };

  const termo = busca.trim().toLowerCase();
  const filtradas = (vendas ?? []).filter((v) => !termo || `${v.numero ?? ''} ${v.clienteNome ?? ''}`.toLowerCase().includes(termo));

  return (
    <Dialogo
      aberto={aberto}
      onFechar={onFechar}
      ocupado={emitindo}
      largura="lg"
      icone={<FilePlus2 size={20} className="text-accent-9" aria-hidden="true" />}
      titulo={previa ? `Prévia da NF-e — ${numeroVenda(previa.venda.numero)}` : 'Preparar NF-e'}
      descricao={previa ? 'Conferência somente leitura: nada foi gravado.' : 'Escolha a venda. A preparação só confere os dados; não emite nada.'}
      rodape={previa ? (
        <>
          <Button variant="outline" onClick={() => setPrevia(null)} disabled={emitindo} className="gap-1.5">
            <ArrowLeft size={14} aria-hidden="true" />
            Escolher outra venda
          </Button>
          <Button
            onClick={emitir}
            variant={producao ? 'destructive' : 'primary'}
            disabled={!podeEmitir || emitindo}
            aria-busy={emitindo}
            className="gap-1.5"
            data-acao="emitir"
          >
            {emitindo ? <Carregando rotulo="Emitindo" /> : <Send size={14} aria-hidden="true" />}
            {producao ? 'Emitir NF-e em PRODUÇÃO' : 'Emitir NF-e em homologação'}
          </Button>
        </>
      ) : undefined}
    >
      {erro && <div className="mb-3"><Alerta tom="perigo" titulo={erro} /></div>}

      {!previa ? (
        <div className="space-y-3">
          <div className="relative">
            <Search size={14} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-muted" />
            <Input aria-label="Buscar venda" placeholder="Buscar por número da venda ou cliente" className="h-9 pl-9 text-xs" value={busca} onChange={(e) => setBusca(e.target.value)} />
          </div>
          {vendas === null ? (
            <p role="status" className="py-6 text-center text-sm text-fg-muted">Carregando vendas…</p>
          ) : filtradas.length === 0 ? (
            <p className="py-6 text-center text-sm text-fg-muted">Nenhuma venda aprovada disponível para preparação.</p>
          ) : (
            <ul className="divide-y divide-border/60 rounded-4 border border-border/80" aria-label="Vendas disponíveis">
              {filtradas.map((v) => (
                <li key={v.id} className="flex items-center justify-between gap-3 p-3">
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-fg-primary">{numeroVenda(v.numero)}</p>
                    <p className="truncate text-xs text-fg-secondary">{v.clienteNome ?? 'Sem cliente'} · {data(v.data)} · {moeda(v.valorTotal)}</p>
                    {v.nfe && <div className="mt-1"><SeloSituacao situacao={v.nfe.situacao} /></div>}
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    className="shrink-0 gap-1.5 text-xs"
                    onClick={() => preparar(v.id)}
                    disabled={preparando !== null}
                    aria-busy={preparando === v.id}
                    aria-label={`Preparar NF-e da ${numeroVenda(v.numero)}`}
                  >
                    {preparando === v.id && <Carregando rotulo="Preparando" />}
                    Preparar
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <PreviaPreparacao previa={previa} />
          {producao && previa.emissao.permitido && (
            <ConfirmacaoProducao marcado={producaoConfirmada} onMudar={setProducaoConfirmada} />
          )}
        </div>
      )}
    </Dialogo>
  );
}

/** Produção: confirmação explícita antes de emitir/reenviar (usado também no reenvio). */
export function ConfirmacaoProducao({ marcado, onMudar }: { marcado: boolean; onMudar: (v: boolean) => void }) {
  return (
    <div className="space-y-2 rounded-4 border border-danger/30 bg-danger-bg p-4" data-confirmacao="producao">
      <p className="flex items-center gap-2 text-sm font-bold text-danger">
        <AlertTriangle size={16} aria-hidden="true" />
        PRODUÇÃO: esta NF-e terá valor fiscal.
      </p>
      <p className="text-xs text-fg-secondary">
        Será transmitida à SEFAZ em nome do emitente e ao destinatário real. Depois de autorizada, só pode ser desfeita por cancelamento, em até 24 horas.
      </p>
      <label className="flex items-start gap-2 text-sm text-fg-primary">
        <input type="checkbox" checked={marcado} onChange={(e) => onMudar(e.target.checked)} className="mt-0.5" data-acao="confirmar-producao" />
        <span>Conferi os dados e entendo que esta NF-e será emitida em PRODUÇÃO, com valor fiscal.</span>
      </label>
    </div>
  );
}

/** Resumo + pendências de uma preparação (usado também no reenvio). */
export function PreviaPreparacao({ previa, mostrarEmissao = true }: { previa: PreparacaoNfeVisao; mostrarEmissao?: boolean }) {
  const linhas: Array<[string, React.ReactNode]> = [
    ['Venda', numeroVenda(previa.venda.numero)],
    ['Cliente', previa.venda.clienteNome ?? '—'],
    ['CPF/CNPJ', <span key="doc" className="font-mono">{previa.venda.clienteDocumento ?? '—'}</span>],
    ['Valor', moeda(previa.venda.valorTotal)],
    ['Itens', String(previa.venda.quantidadeItens)],
    ['Forma de pagamento', previa.formaPagamento ?? '—'],
    ['Ambiente', previa.ambiente === 'homologacao'
      ? 'Homologação (sem valor fiscal)'
      : previa.ambiente === 'producao'
        ? <span key="amb" className="font-bold text-danger" data-ambiente="producao">PRODUÇÃO (com valor fiscal)</span>
        : previa.ambiente ?? '—'],
    ['Natureza da operação', previa.naturezaOperacao ?? '—'],
  ];
  return (
    <div className="space-y-4" data-previa={previa.venda.id}>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 rounded-4 border border-border/60 bg-brand-50/60 p-4 sm:grid-cols-2">
        {linhas.map(([rotulo, valor]) => (
          <div key={rotulo} className="flex justify-between gap-3 text-xs sm:block">
            <dt className="font-medium text-fg-muted">{rotulo}</dt>
            <dd className="text-right font-semibold text-fg-primary sm:text-left">{valor}</dd>
          </div>
        ))}
      </dl>

      {previa.bloqueios.length > 0 ? (
        <Alerta tom="perigo" titulo="Existem pendências fiscais que precisam ser corrigidas antes da emissão.">
          Corrija o cadastro (cliente, produto, forma de pagamento) ou aguarde as definições fiscais pendentes. Esta tela não altera nenhum cadastro.
        </Alerta>
      ) : mostrarEmissao && !previa.emissao.permitido && previa.emissao.motivo ? (
        <Alerta tom="info" titulo="Emissão indisponível">{previa.emissao.motivo}</Alerta>
      ) : (
        <Alerta tom="sucesso" titulo="Nenhuma pendência encontrada.">
          {previa.ambiente === 'producao' ? 'A emissão será feita em PRODUÇÃO, com valor fiscal.' : 'A emissão será feita em homologação, sem valor fiscal.'}
        </Alerta>
      )}

      <ListaPendencias tipo="bloqueio" ocorrencias={previa.bloqueios} />
      <ListaPendencias tipo="aviso" ocorrencias={previa.avisos} />
    </div>
  );
}
