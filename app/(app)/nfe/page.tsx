'use client';

// Tela /nfe — gestão de NF-e. Tudo o que aparece vem das server
// actions de app/actions/nfe.ts: lista, indicadores e situação da
// configuração fiscal são dados reais; as ações disponíveis são as que o
// servidor devolve. A tela não decide regra fiscal nem fala com a Notaas.
// O selo do título mostra o ambiente da configuração fiscal ATIVA.

import * as React from 'react';
import { FilePlus2, Receipt, RefreshCw } from 'lucide-react';
import { PageHeader } from '@/components/layout/page-header';
import { Button } from '@/components/ui/button';
import { toast } from '@/lib/toast';
import { listarPainelNfe } from '@/app/actions/nfe';
import type { PainelNfe } from '@/lib/fiscal/nfe-painel';
import { IndicadoresNfeCards, SeloConfiguracaoFiscal } from '@/components/nfe/indicadores';
import { TabelaNfe } from '@/components/nfe/tabela-nfe';
import { PreparacaoDialogo } from '@/components/nfe/preparacao-dialogo';
import { DetalheNfe } from '@/components/nfe/detalhe-nfe';
import { Alerta } from '@/components/nfe/dialogo';

export default function NfePage() {
  const [painel, setPainel] = React.useState<PainelNfe | null>(null);
  const [carregando, setCarregando] = React.useState(true);
  const [atualizando, setAtualizando] = React.useState(false);
  const [erro, setErro] = React.useState<string | null>(null);
  const [preparando, setPreparando] = React.useState(false);
  const [vendaAberta, setVendaAberta] = React.useState<string | null>(null);

  // Busca a lista e aplica a resposta da action (só nos callbacks da promessa).
  const buscar = React.useCallback(() => {
    let vivo = true;
    listarPainelNfe()
      .then((r) => {
        if (!vivo) return;
        if (r.success) {
          setPainel(r.data);
          setErro(null);
        } else {
          setErro(r.error);
        }
      })
      .catch(() => { if (vivo) setErro('Não foi possível carregar as NF-e agora. Tente novamente em instantes.'); })
      .finally(() => {
        if (!vivo) return;
        setCarregando(false);
        setAtualizando(false);
      });
    return () => { vivo = false; };
  }, []);

  const carregar = (silencioso = false) => {
    if (silencioso) setAtualizando(true);
    buscar();
  };

  React.useEffect(() => buscar(), [buscar]);

  const ambiente = painel?.configuracao?.ambiente ?? null;

  return (
    <div className="space-y-4 animate-in fade-in duration-300">
      <PageHeader
        title="NF-e"
        subtitle="Gerenciamento de Notas Fiscais Eletrônicas"
        icon={Receipt}
        badge={ambiente === 'producao' ? 'Produção' : ambiente === 'homologacao' ? 'Homologação' : undefined}
        badgeVariant={ambiente === 'producao' ? 'emerald' : 'amber'}
        breadcrumbs={[
          { label: 'Início', href: '/dashboard' },
          { label: 'Vendas' },
          { label: 'NF-e' },
        ]}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={() => carregar(true)} disabled={atualizando || carregando} aria-busy={atualizando} className="gap-2">
              <RefreshCw size={16} aria-hidden="true" className={atualizando ? 'motion-safe:animate-spin' : ''} />
              <span>Atualizar</span>
            </Button>
            <Button onClick={() => setPreparando(true)} className="gap-2" data-acao="preparar">
              <FilePlus2 size={16} aria-hidden="true" />
              <span>Preparar NF-e</span>
            </Button>
          </div>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        {painel && <SeloConfiguracaoFiscal configuracao={painel.configuracao} />}
        {painel && !painel.emissaoHabilitada && (
          <span className="text-xs text-fg-muted" data-aviso="emissao-desabilitada">
            Emissão de NF-e temporariamente desabilitada. A preparação e a consulta de documentos continuam disponíveis.
          </span>
        )}
      </div>

      {erro && <Alerta tom="perigo" titulo={erro} />}

      <IndicadoresNfeCards indicadores={painel?.indicadores ?? null} carregando={carregando} />

      {painel?.truncado && (
        <p className="text-xs text-fg-muted">Mostrando os documentos mais recentes; refine pelos filtros de período.</p>
      )}

      <TabelaNfe linhas={painel?.linhas ?? []} carregando={carregando} onAbrir={setVendaAberta} />

      {preparando && (
        <PreparacaoDialogo
          aberto
          onFechar={() => setPreparando(false)}
          onEmitida={(vendaId) => {
            setPreparando(false);
            toast.success('Envio da NF-e registrado.');
            carregar(true);
            setVendaAberta(vendaId);
          }}
        />
      )}

      {vendaAberta && (
        <DetalheNfe key={vendaAberta} vendaId={vendaAberta} onFechar={() => setVendaAberta(null)} onAlterado={() => carregar(true)} />
      )}
    </div>
  );
}
