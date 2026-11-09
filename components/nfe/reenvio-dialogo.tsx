'use client';

// Reenvio após erro = NOVA tentativa t(n+1), nunca a anterior de novo. Antes
// de confirmar, a venda é preparada outra vez (dados ATUAIS) e as pendências
// aparecem; com bloqueio, não há como confirmar. A confirmação leva o
// payloadHash DESTA prévia: o servidor prepara de novo, recalcula e só cria
// a nova tentativa se os dados forem os mesmos. Se mudaram, a prévia vista é
// descartada e é preciso revisar de novo — nada é atualizado em silêncio.
// A nova tentativa nasce no ambiente da configuração ATIVA; em PRODUÇÃO
// (Etapa 9) exige a mesma confirmação explícita da emissão.

import * as React from 'react';
import { RefreshCw, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { prepararNfe, reenviarNfeAposErro } from '@/app/actions/nfe';
import type { PreparacaoNfeVisao, TentativaNfeVisao } from '@/lib/fiscal/nfe-painel';
import { Alerta, Carregando, Dialogo } from './dialogo';
import { ConfirmacaoProducao, PreviaPreparacao } from './preparacao-dialogo';

interface Props {
  aberto: boolean;
  onFechar: () => void;
  vendaId: string;
  rotuloVenda: string;
  anterior: TentativaNfeVisao;
  onConcluido: (mensagem: string) => void;
}

const FALHA = 'Não foi possível concluir agora. Tente novamente em instantes.';

export function ReenvioDialogo({ aberto, onFechar, vendaId, rotuloVenda, anterior, onConcluido }: Props) {
  const [previa, setPrevia] = React.useState<PreparacaoNfeVisao | null>(null);
  const [preparando, setPreparando] = React.useState(true);
  const [motivo, setMotivo] = React.useState('');
  const [enviando, setEnviando] = React.useState(false);
  const [erro, setErro] = React.useState<string | null>(null);
  const [dadosAlterados, setDadosAlterados] = React.useState(false);
  const [producaoConfirmada, setProducaoConfirmada] = React.useState(false);

  // Prepara a venda com os dados atuais (só nos callbacks da promessa).
  const buscarPrevia = React.useCallback(() => {
    let vivo = true;
    prepararNfe(vendaId)
      .then((r) => { if (vivo) { if (r.success) setPrevia(r.data); else setErro(r.error); } })
      .catch(() => { if (vivo) setErro(FALHA); })
      .finally(() => { if (vivo) setPreparando(false); });
    return () => { vivo = false; };
  }, [vendaId]);

  // Montado só enquanto aberto: prepara uma vez ao abrir.
  React.useEffect(() => buscarPrevia(), [buscarPrevia]);

  /** Depois de "dados alterados": nova prévia, novo hash, nova confirmação. */
  const revisarNovamente = () => {
    setDadosAlterados(false);
    setErro(null);
    setMotivo('');
    setProducaoConfirmada(false);
    setPrevia(null);
    setPreparando(true);
    buscarPrevia();
  };

  const semBloqueios = !!previa && previa.bloqueios.length === 0 && !!previa.payloadHash;
  const producao = previa?.ambiente === 'producao';
  const podeConfirmar = semBloqueios && (!producao || producaoConfirmada);

  const confirmar = async () => {
    if (enviando || !podeConfirmar || !previa?.payloadHash) return;
    if (!motivo.trim()) { setErro('Informe o motivo do reenvio.'); return; }
    setEnviando(true);
    setErro(null);
    try {
      const r = await reenviarNfeAposErro(anterior.id, motivo.trim(), previa.payloadHash, previa.ambiente ?? undefined);
      if (r.success) {
        onConcluido(r.data.resultado === 'ANTERIOR_AUTORIZADA'
          ? 'A Notaas informou que a tentativa anterior foi autorizada; nenhuma nova tentativa foi criada.'
          : `Tentativa ${r.data.novaTentativa?.tentativa ?? anterior.tentativa + 1} criada e enviada.`);
      } else if (r.codigo === 'HASH_DIVERGENTE') {
        // A prévia que a pessoa viu não vale mais: descarta e pede revisão.
        setPrevia(null);
        setMotivo('');
        setProducaoConfirmada(false);
        setDadosAlterados(true);
      } else {
        setErro(r.error);
      }
    } catch {
      setErro(FALHA);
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
      icone={<RotateCcw size={20} className="text-accent-9" aria-hidden="true" />}
      titulo="Reenviar NF-e"
      descricao={`${rotuloVenda} · será criada a tentativa ${anterior.tentativa + 1}; a tentativa ${anterior.tentativa} fica no histórico.`}
      rodape={
        <>
          <Button variant="outline" onClick={onFechar} disabled={enviando}>Cancelar</Button>
          <Button
            onClick={confirmar}
            variant={producao ? 'destructive' : 'primary'}
            disabled={!podeConfirmar || enviando || preparando}
            aria-busy={enviando}
            className="gap-1.5"
            data-acao="confirmar-reenvio"
          >
            {enviando && <Carregando rotulo="Reenviando" />}
            {producao ? 'Confirmar reenvio em PRODUÇÃO' : 'Confirmar reenvio'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {erro && <Alerta tom="perigo" titulo={erro} />}
        <div className="rounded-4 border border-border/60 bg-brand-50/60 p-3 text-xs">
          <p className="font-semibold text-fg-primary">Tentativa anterior: {anterior.tentativa}</p>
          <p className="mt-0.5 text-fg-secondary">Motivo do erro: {anterior.motivo ?? 'não informado'}</p>
        </div>

        {dadosAlterados ? (
          <div className="space-y-3" data-estado="dados-alterados">
            <Alerta tom="atencao" titulo="Os dados da venda foram alterados desde a última preparação.">
              Revise a NF-e novamente antes de reenviar. Nenhuma nova tentativa foi criada.
            </Alerta>
            <Button variant="outline" onClick={revisarNovamente} className="gap-1.5" data-acao="revisar-novamente">
              <RefreshCw size={14} aria-hidden="true" />
              Revisar novamente
            </Button>
          </div>
        ) : preparando ? (
          <p role="status" className="py-4 text-center text-sm text-fg-muted">Preparando a venda com os dados atuais…</p>
        ) : previa ? (
          <>
            <PreviaPreparacao previa={previa} mostrarEmissao={false} />
            {semBloqueios && (
              <div className="space-y-1.5">
                <label htmlFor="reenvio-motivo" className="block text-xs font-semibold text-fg-secondary">Motivo do reenvio *</label>
                <textarea
                  id="reenvio-motivo"
                  rows={3}
                  value={motivo}
                  onChange={(e) => setMotivo(e.target.value)}
                  aria-required="true"
                  placeholder="O que foi corrigido desde a tentativa anterior"
                  className="w-full rounded-3 border border-border bg-surface p-3 text-sm text-fg-primary placeholder:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-9/40"
                />
              </div>
            )}
            {semBloqueios && producao && <ConfirmacaoProducao marcado={producaoConfirmada} onMudar={setProducaoConfirmada} />}
          </>
        ) : null}
      </div>
    </Dialogo>
  );
}
