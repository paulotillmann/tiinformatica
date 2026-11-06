'use client';

// Cancelamento de NF-e autorizada (Etapa 7). Duas etapas, confirmação dupla:
//   1. motivo (15 a 255 caracteres), com o prazo legal à vista;
//   2. digitar o NÚMERO da NF-e e marcar que entende que é definitivo.
// O servidor confere tudo de novo (permissão /nfe + /admin/fiscal, trava,
// prazo, estado e o número digitado). O cancelamento só vale quando a SEFAZ
// confirmar; até lá a nota segue autorizada.

import * as React from 'react';
import { AlertTriangle, ArrowLeft, Ban } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cancelarNfe } from '@/app/actions/nfe';
import type { TentativaNfeVisao } from '@/lib/fiscal/nfe-painel';
import { MOTIVO_MAX, MOTIVO_MIN, normalizaMotivoCancelamento } from '@/supabase/functions/_shared/nfe-cancelamento';
import { Alerta, Carregando, Dialogo } from './dialogo';
import { dataHora } from './formato';

interface Props {
  aberto: boolean;
  onFechar: () => void;
  tentativa: TentativaNfeVisao;
  rotuloVenda: string;
  onConcluido: (mensagem: string) => void;
}

const campoTexto = 'w-full rounded-3 border border-border bg-surface p-3 text-sm text-fg-primary placeholder:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-9/40';

export function CancelamentoDialogo({ aberto, onFechar, tentativa, rotuloVenda, onConcluido }: Props) {
  const [motivo, setMotivo] = React.useState('');
  const [numero, setNumero] = React.useState('');
  const [ciente, setCiente] = React.useState(false);
  const [etapa, setEtapa] = React.useState<'motivo' | 'confirmar'>('motivo');
  const [enviando, setEnviando] = React.useState(false);
  const [erro, setErro] = React.useState<string | null>(null);

  // Montado só enquanto aberto (ver detalhe-nfe.tsx): o estado nasce limpo.
  const tamanho = motivo.replace(/\s+/g, ' ').trim().length;
  const numeroNota = tentativa.numero === null ? '' : String(tentativa.numero);

  const avancar = () => {
    if (!normalizaMotivoCancelamento(motivo)) {
      setErro(`O motivo deve ter entre ${MOTIVO_MIN} e ${MOTIVO_MAX} caracteres.`);
      return;
    }
    setErro(null);
    setEtapa('confirmar');
  };

  const confirmado = numero.trim() === numeroNota && numeroNota !== '' && ciente;

  const executar = async () => {
    if (enviando || !confirmado) return;
    setEnviando(true);
    setErro(null);
    try {
      const r = await cancelarNfe(tentativa.id, motivo, numero.trim());
      if (r.success) {
        onConcluido('Cancelamento solicitado. A NF-e só fica cancelada quando a SEFAZ confirmar: use "Consultar status" em alguns instantes.');
      } else {
        setErro(r.error);
        if (r.codigo === 'MOTIVO_OBRIGATORIO') setEtapa('motivo');
      }
    } catch {
      setErro('Não foi possível concluir agora. Use "Consultar status" antes de tentar de novo.');
    } finally {
      setEnviando(false);
    }
  };

  return (
    <Dialogo
      aberto={aberto}
      onFechar={onFechar}
      ocupado={enviando}
      largura="lg"
      icone={<Ban size={20} className="text-danger" aria-hidden="true" />}
      titulo="Cancelar NF-e"
      descricao={`${rotuloVenda} · NF-e nº ${numeroNota || '—'}${tentativa.serie !== null ? ` · série ${tentativa.serie}` : ''}`}
      rodape={etapa === 'motivo' ? (
        <>
          <Button variant="outline" onClick={onFechar}>Voltar sem cancelar</Button>
          <Button onClick={avancar} data-acao="avancar-cancelamento">Continuar</Button>
        </>
      ) : (
        <>
          <Button variant="outline" onClick={() => setEtapa('motivo')} disabled={enviando} className="gap-1.5"><ArrowLeft size={14} aria-hidden="true" />Voltar</Button>
          <Button variant="destructive" onClick={executar} disabled={enviando || !confirmado} aria-busy={enviando} data-acao="confirmar-cancelamento" className="gap-1.5">
            {enviando && <Carregando rotulo="Pedindo" />}
            Cancelar NF-e definitivamente
          </Button>
        </>
      )}
    >
      {erro && <div className="mb-3"><Alerta tom="perigo" titulo={erro} /></div>}

      {etapa === 'motivo' ? (
        <div className="space-y-4">
          <Alerta tom="atencao" titulo="O cancelamento é definitivo e não pode ser desfeito." icone={<AlertTriangle size={15} aria-hidden="true" />}>
            {tentativa.prazoCancelamentoAte
              ? <>Prazo legal: até <span className="font-semibold">{dataHora(tentativa.prazoCancelamentoAte)}</span> (24 horas após a autorização).</>
              : 'Prazo legal: 24 horas após a autorização.'}
          </Alerta>
          <div className="space-y-1.5">
            <label htmlFor="cancelamento-motivo" className="block text-xs font-semibold text-fg-secondary">Motivo do cancelamento * (vai para a SEFAZ)</label>
            <textarea
              id="cancelamento-motivo"
              rows={3}
              maxLength={MOTIVO_MAX + 50}
              value={motivo}
              onChange={(e) => setMotivo(e.target.value)}
              className={campoTexto}
              placeholder="Ex.: Venda desfeita a pedido do cliente antes da entrega da mercadoria"
              aria-required="true"
              aria-describedby="cancelamento-contador"
            />
            <p id="cancelamento-contador" className={`text-xs ${tamanho >= MOTIVO_MIN && tamanho <= MOTIVO_MAX ? 'text-fg-muted' : 'text-danger'}`}>
              {tamanho} de {MOTIVO_MIN} a {MOTIVO_MAX} caracteres
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-3" data-etapa="confirmar">
          <Alerta tom="perigo" titulo={`Você está cancelando a NF-e nº ${numeroNota}.`}>
            Motivo: <span className="text-fg-primary">{motivo.replace(/\s+/g, ' ').trim()}</span>
          </Alerta>
          <div className="space-y-1.5">
            <label htmlFor="cancelamento-numero" className="block text-xs font-semibold text-fg-secondary">
              Para confirmar, digite o número da NF-e ({numeroNota})
            </label>
            <Input id="cancelamento-numero" value={numero} onChange={(e) => setNumero(e.target.value)} inputMode="numeric" autoComplete="off" className="font-mono" aria-required="true" />
          </div>
          <label className="flex items-start gap-2 text-sm text-fg-primary">
            <input type="checkbox" checked={ciente} onChange={(e) => setCiente(e.target.checked)} className="mt-0.5" />
            <span>Entendo que o cancelamento é definitivo e será comunicado à SEFAZ.</span>
          </label>
        </div>
      )}
    </Dialogo>
  );
}
