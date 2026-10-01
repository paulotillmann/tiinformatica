'use client';

// Conciliação manual de uma tentativa sem confirmação da Notaas (E4.2).
// Conciliar NÃO emite: descobre o resultado da tentativa existente.
//
//   A  "Localizei a NF-e na Notaas": só invoiceId + motivo. Status, número,
//      série, chave e protocolo vêm da consulta que o servidor faz à Notaas.
//   B  "Confirmei que a NF-e não existe": só motivo + confirmação. Encerra a
//      tentativa; uma nova tentativa é outra ação (Reenviar NF-e), separada.
//
// Duas etapas: preencher → confirmar. O servidor confere permissão
// (/nfe + /admin/fiscal), estado e evidência de novo.

import * as React from 'react';
import { AlertTriangle, ArrowLeft, Search, ShieldAlert, SearchX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { conciliarNfe } from '@/app/actions/nfe';
import type { TentativaNfeVisao } from '@/lib/fiscal/nfe-painel';
import { Alerta, Carregando, Dialogo } from './dialogo';

type Caso = 'A' | 'B';

interface Props {
  aberto: boolean;
  onFechar: () => void;
  tentativa: TentativaNfeVisao;
  rotuloVenda: string;
  onConcluida: (mensagem: string) => void;
}

const campoTexto = 'w-full rounded-3 border border-border bg-surface p-3 text-sm text-fg-primary placeholder:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-9/40';

export function ConciliacaoDialogo({ aberto, onFechar, tentativa, rotuloVenda, onConcluida }: Props) {
  const [caso, setCaso] = React.useState<Caso | null>(null);
  const [invoiceId, setInvoiceId] = React.useState('');
  const [motivo, setMotivo] = React.useState('');
  const [confirmouPainel, setConfirmouPainel] = React.useState(false);
  const [etapa, setEtapa] = React.useState<'preencher' | 'confirmar'>('preencher');
  const [enviando, setEnviando] = React.useState(false);
  const [erro, setErro] = React.useState<string | null>(null);

  // Montado só enquanto aberto (ver detalhe-nfe.tsx): o estado nasce limpo.

  const faltando = (): string | null => {
    if (!caso) return 'Escolha o que foi verificado na Notaas.';
    if (caso === 'A' && !invoiceId.trim()) return 'Informe o identificador da NF-e (invoiceId) encontrado na Notaas.';
    if (!motivo.trim()) return 'Informe o motivo/observação da conciliação.';
    if (caso === 'B' && !confirmouPainel) return 'Confirme que verificou no painel da Notaas que nenhuma NF-e foi criada.';
    return null;
  };

  const avancar = () => {
    const f = faltando();
    if (f) { setErro(f); return; }
    setErro(null);
    setEtapa('confirmar');
  };

  const executar = async () => {
    if (enviando || !caso) return;
    setEnviando(true);
    setErro(null);
    try {
      const r = await conciliarNfe(
        tentativa.id,
        caso === 'A' ? { tipo: 'VINCULAR_INVOICE', invoiceId: invoiceId.trim() } : { tipo: 'CONFIRMAR_INEXISTENTE' },
        motivo.trim(),
      );
      if (r.success) {
        onConcluida(r.data.resultado === 'CONCILIADA'
          ? 'NF-e conciliada: os dados foram confirmados na Notaas.'
          : 'Tentativa encerrada sem NF-e. Para emitir, use "Reenviar NF-e" (nova tentativa).');
      } else {
        setErro(r.error);
        setEtapa('preencher');
      }
    } catch {
      setErro('Não foi possível concluir agora. Tente novamente em instantes.');
      setEtapa('preencher');
    } finally {
      setEnviando(false);
    }
  };

  const opcao = (valor: Caso, titulo: string, texto: string, Icone: typeof Search) => (
    <label className={`flex cursor-pointer gap-3 rounded-4 border p-3 transition-colors ${caso === valor ? 'border-accent-9 bg-accent-9/5' : 'border-border hover:bg-brand-100/40'}`}>
      <input type="radio" name="caso-conciliacao" value={valor} checked={caso === valor} onChange={() => { setCaso(valor); setErro(null); }} className="mt-1" />
      <span>
        <span className="flex items-center gap-1.5 text-sm font-bold text-fg-primary"><Icone size={15} aria-hidden="true" />{titulo}</span>
        <span className="mt-0.5 block text-xs text-fg-muted">{texto}</span>
      </span>
    </label>
  );

  return (
    <Dialogo
      aberto={aberto}
      onFechar={onFechar}
      ocupado={enviando}
      largura="lg"
      icone={<ShieldAlert size={20} className="text-warning" aria-hidden="true" />}
      titulo="Conciliar NF-e"
      descricao={`${rotuloVenda} · tentativa ${tentativa.tentativa}. Conciliar não emite nenhuma nota.`}
      rodape={etapa === 'preencher' ? (
        <>
          <Button variant="outline" onClick={onFechar}>Cancelar</Button>
          <Button onClick={avancar} data-acao="avancar-conciliacao">Continuar</Button>
        </>
      ) : (
        <>
          <Button variant="outline" onClick={() => setEtapa('preencher')} disabled={enviando} className="gap-1.5"><ArrowLeft size={14} aria-hidden="true" />Voltar</Button>
          <Button onClick={executar} disabled={enviando} aria-busy={enviando} data-acao="confirmar-conciliacao" className="gap-1.5">
            {enviando && <Carregando rotulo="Conciliando" />}
            {caso === 'A' ? 'Consultar a Notaas e conciliar' : 'Confirmar que a NF-e não existe'}
          </Button>
        </>
      )}
    >
      {erro && <div className="mb-3"><Alerta tom="perigo" titulo={erro} /></div>}

      {etapa === 'preencher' ? (
        <div className="space-y-4">
          <fieldset className="space-y-2">
            <legend className="mb-1 text-xs font-semibold text-fg-secondary">O que você verificou no painel da Notaas?</legend>
            {opcao('A', 'Localizei a NF-e na Notaas', 'Informe só o identificador (invoiceId). Os demais dados serão consultados na Notaas.', Search)}
            {opcao('B', 'Confirmei que a NF-e não existe na Notaas', 'Encerra esta tentativa sem nota. Emitir de novo é uma ação separada.', SearchX)}
          </fieldset>

          {caso === 'A' && (
            <div className="space-y-1.5">
              <label htmlFor="conciliacao-invoice" className="block text-xs font-semibold text-fg-secondary">Identificador da NF-e na Notaas (invoiceId) *</label>
              <Input id="conciliacao-invoice" value={invoiceId} onChange={(e) => setInvoiceId(e.target.value)} placeholder="ex.: 9f1c…" className="font-mono text-sm" autoComplete="off" aria-required="true" />
            </div>
          )}
          {caso === 'B' && (
            <Alerta tom="atencao" titulo="Use esta opção somente após confirmar no painel da Notaas que nenhuma NF-e foi criada para esta tentativa." icone={<AlertTriangle size={15} aria-hidden="true" />}>
              <label className="mt-2 flex items-start gap-2 text-fg-primary">
                <input type="checkbox" checked={confirmouPainel} onChange={(e) => setConfirmouPainel(e.target.checked)} className="mt-0.5" />
                <span>Confirmei no painel da Notaas que nenhuma NF-e foi criada para esta tentativa.</span>
              </label>
            </Alerta>
          )}
          {caso && (
            <div className="space-y-1.5">
              <label htmlFor="conciliacao-motivo" className="block text-xs font-semibold text-fg-secondary">Motivo / observação *</label>
              <textarea id="conciliacao-motivo" rows={3} value={motivo} onChange={(e) => setMotivo(e.target.value)} className={campoTexto} placeholder="O que foi verificado e onde" aria-required="true" />
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3" data-etapa="confirmar">
          {caso === 'A' ? (
            <Alerta tom="info" titulo="O sistema consultará a Notaas para validar se esta NF-e pertence a esta venda.">
              Só será vinculada se destinatário, valor, modelo, ambiente e data conferirem. Identificador informado: <span className="font-mono">{invoiceId.trim()}</span>
            </Alerta>
          ) : (
            <Alerta tom="atencao" titulo="Esta tentativa será encerrada como NF-e inexistente.">
              Nenhuma nota será emitida agora. Se a NF-e existir na Notaas, declarar que não existe pode levar a uma nota duplicada depois.
            </Alerta>
          )}
          <p className="text-xs text-fg-muted">Motivo: <span className="text-fg-primary">{motivo.trim()}</span></p>
        </div>
      )}
    </Dialogo>
  );
}
