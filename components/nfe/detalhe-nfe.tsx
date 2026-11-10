'use client';

// Detalhe da NF-e de uma venda: tentativa atual, dados da autorização, ações
// e histórico. As ações aparecem SÓ quando o servidor marca como disponíveis
// (acoes.*.permitido, calculado pelas mesmas regras que as actions usam para
// recusar); a action confere tudo de novo ao executar.
//
// DANFE (visualizar, imprimir, baixar) e XML (baixar) só para NF-e autorizada
// ou cancelada; a rota /api/nfe/... confere tudo de novo e audita.
// Cancelar NF-e (Etapa 7): só quando o servidor libera (prazo, trava, tela
// fiscal); diálogo com motivo e confirmação dupla. XML do cancelamento (Etapa
// 9): só para nota cancelada; na 1ª vez a Edge busca na Notaas e guarda.
// O ambiente do documento (homologação/produção) fica sempre visível, e
// tpAmb diferente dele aparece como alerta. Enviar por e-mail (Etapa 8): o
// cliente recebe DANFE + XML; o histórico de envios fica no detalhe.

import * as React from 'react';
import { AlertTriangle, Ban, CheckCircle2, Clock, Copy, Download, Eye, FileCode, FileText, HelpCircle, Loader2, Mail, Printer, RefreshCw, RotateCcw, ShieldAlert, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from '@/lib/toast';
import { consultarStatusNfe, detalharNfe } from '@/app/actions/nfe';
import type { DetalheNfeVenda, EventoNfe, TentativaNfeVisao } from '@/lib/fiscal/nfe-painel';
import { Alerta, Carregando, Dialogo } from './dialogo';
import { ConciliacaoDialogo } from './conciliacao-dialogo';
import { ReenvioDialogo } from './reenvio-dialogo';
import { CancelamentoDialogo } from './cancelamento-dialogo';
import { EmailDialogo } from './email-dialogo';
import { STATUS_ROTULO, SeloEnvioIncerto, SeloSituacao } from './situacao';
import { chaveEmBlocos, dataHora, moeda, numeroSerie, numeroVenda } from './formato';
import { buscarArquivoNfe, imprimirBlob, mostrarNaAba, salvarBlob, type AcaoArquivo } from './arquivos-nfe';

const EVENTOS: Record<EventoNfe, string> = {
  NFE_EMISSAO_INICIADA: 'Emissão iniciada',
  NFE_NOVA_TENTATIVA: 'Nova tentativa criada',
  NFE_ENVIO_ACEITO: 'Envio aceito pela Notaas',
  NFE_ALERTA_AMBIENTE_PRODUCAO: 'Envio aceito — alerta de ambiente (Notaas em produção)',
  NFE_ALERTA_AMBIENTE_HOMOLOGACAO: 'Envio aceito — alerta de ambiente (Notaas em homologação)',
  NFE_STATUS_ATUALIZADO: 'Status atualizado',
  NFE_DADOS_FISCAIS_COMPLEMENTADOS: 'Dados fiscais complementados',
  NFE_ERRO: 'Erro',
  NFE_ENVIO_INCERTO: 'Envio sem confirmação',
  NFE_CONCILIACAO_NECESSARIA: 'Conciliação necessária',
  NFE_CONCILIACAO_RESOLVIDA: 'Conciliação resolvida',
  NFE_WEBHOOK_REJEITADO: 'Aviso da Notaas rejeitado (dados conflitantes)',
  NFE_CONFIGURACAO_VALIDADA: 'Configuração fiscal validada',
  NFE_XML_ARMAZENADO: 'XML autorizado guardado',
  NFE_DANFE_GERADO: 'DANFE gerado',
  NFE_XML_BAIXADO: 'XML baixado',
  NFE_XML_CANCELAMENTO_ARMAZENADO: 'XML do cancelamento guardado',
  NFE_XML_CANCELAMENTO_BAIXADO: 'XML do cancelamento baixado',
  NFE_CANCELAMENTO_SOLICITADO: 'Cancelamento solicitado',
  NFE_CANCELAMENTO_ACEITO: 'Cancelamento aceito pela Notaas (aguardando SEFAZ)',
  NFE_CANCELAMENTO_RECUSADO: 'Cancelamento recusado',
  NFE_CANCELAMENTO_INCERTO: 'Cancelamento sem confirmação da Notaas',
  NFE_EMAIL_SOLICITADO: 'Envio por e-mail solicitado',
  NFE_EMAIL_ENVIADO: 'Enviada ao cliente por e-mail',
  NFE_EMAIL_RECUSADO: 'Envio por e-mail recusado',
  NFE_EMAIL_INCERTO: 'Envio por e-mail sem confirmação',
  NFE_EMAIL_SEM_DESTINATARIO: 'Envio automático não feito: cliente sem e-mail no cadastro',
};

const STATUS_ENVIO = {
  enviando: 'Enviando', enviado: 'Enviado', recusado: 'Recusado', incerto: 'Sem confirmação',
} as const;

const ACOES_ROTULO = {
  consultarStatus: 'Consultar status', conciliar: 'Conciliar NF-e', reenviar: 'Reenviar NF-e', arquivos: 'DANFE e XML', cancelar: 'Cancelar NF-e',
  xmlCancelamento: 'XML do cancelamento', enviarEmail: 'Enviar por e-mail',
} as const;

const BOTOES_ARQUIVO: Array<{ acao: AcaoArquivo; rotulo: string; Icone: typeof Eye }> = [
  { acao: 'visualizar-danfe', rotulo: 'Visualizar DANFE', Icone: Eye },
  { acao: 'imprimir-danfe', rotulo: 'Imprimir DANFE', Icone: Printer },
  { acao: 'baixar-danfe', rotulo: 'Baixar DANFE', Icone: Download },
  { acao: 'baixar-xml', rotulo: 'Baixar XML', Icone: FileCode },
];

interface Props {
  /** Montado com key={vendaId}: trocar de venda recria o painel. */
  vendaId: string;
  onFechar: () => void;
  /** Algo mudou no servidor: atualizar a lista. */
  onAlterado: () => void;
}

export function DetalheNfe({ vendaId, onFechar, onAlterado }: Props) {
  const [detalhe, setDetalhe] = React.useState<DetalheNfeVenda | null>(null);
  const [erro, setErro] = React.useState<string | null>(null);
  const [consultando, setConsultando] = React.useState(false);
  const [conciliando, setConciliando] = React.useState(false);
  const [reenviando, setReenviando] = React.useState(false);
  const [arquivoEmAndamento, setArquivoEmAndamento] = React.useState<AcaoArquivo | null>(null);
  const [cancelando, setCancelando] = React.useState(false);
  const [enviandoEmail, setEnviandoEmail] = React.useState(false);

  const carregar = React.useCallback(async (id: string) => {
    setErro(null);
    try {
      const r = await detalharNfe(id);
      if (r.success) setDetalhe(r.data);
      else setErro(r.error);
    } catch {
      setErro('Não foi possível carregar o detalhe agora.');
    }
  }, []);

  React.useEffect(() => {
    let vivo = true;
    detalharNfe(vendaId)
      .then((r) => { if (vivo) { if (r.success) setDetalhe(r.data); else setErro(r.error); } })
      .catch(() => { if (vivo) setErro('Não foi possível carregar o detalhe agora.'); });
    return () => { vivo = false; };
  }, [vendaId]);

  const atual = detalhe?.tentativas[0] ?? null;
  const rotuloVenda = detalhe ? numeroVenda(detalhe.venda.numero) : '';

  const depoisDeMudar = async (mensagem?: string) => {
    if (mensagem) toast.success(mensagem);
    await carregar(vendaId);
    onAlterado();
  };

  const consultar = async () => {
    if (!atual || consultando) return;
    setConsultando(true);
    try {
      const r = await consultarStatusNfe(atual.id);
      if (r.success) {
        const aviso = r.data.avisos[0]?.mensagem;
        if (aviso) toast.info(aviso); else toast.success(r.data.alterado ? 'Status atualizado.' : 'Status conferido; sem mudança.');
        await depoisDeMudar();
      } else {
        toast.error(r.error);
      }
    } catch {
      toast.error('Não foi possível consultar o status agora. Tente novamente em instantes.');
    } finally {
      setConsultando(false);
    }
  };

  const obterArquivo = async (acao: AcaoArquivo) => {
    if (!atual || arquivoEmAndamento) return;
    // A aba precisa abrir no clique; senão o navegador bloqueia o pop-up.
    const aba = acao === 'visualizar-danfe' ? window.open('', '_blank') : null;
    if (acao === 'visualizar-danfe' && !aba) {
      toast.error('O navegador bloqueou a nova aba. Permita pop-ups deste site ou use "Baixar DANFE".');
      return;
    }
    setArquivoEmAndamento(acao);
    try {
      const r = await buscarArquivoNfe(atual.id, acao);
      if (!r.ok) {
        aba?.close();
        toast.error(r.erro);
        return;
      }
      if (aba) mostrarNaAba(aba, r.blob);
      else if (acao === 'imprimir-danfe') imprimirBlob(r.blob);
      else salvarBlob(r.blob, r.nome);
      await carregar(vendaId); // o acesso entra no histórico de eventos
    } finally {
      setArquivoEmAndamento(null);
    }
  };

  const copiarChave = async (chave: string) => {
    try {
      await navigator.clipboard.writeText(chave);
      toast.success('Chave de acesso copiada.');
    } catch {
      toast.error('Não foi possível copiar. Selecione a chave e copie manualmente.');
    }
  };

  const indisponiveis = atual
    ? (Object.keys(ACOES_ROTULO) as Array<keyof typeof ACOES_ROTULO>).filter((k) => !atual.acoes[k].permitido)
    : [];

  return (
    <Dialogo
      aberto
      onFechar={onFechar}
      forma="lateral"
      largura="lg"
      icone={<FileText size={20} className="text-accent-9" aria-hidden="true" />}
      titulo={detalhe ? `NF-e — ${rotuloVenda}` : 'NF-e'}
      descricao={detalhe ? `${detalhe.venda.clienteNome ?? 'Cliente não informado'} · ${detalhe.venda.clienteDocumento ?? '—'} · ${moeda(detalhe.venda.valorTotal)}` : 'Carregando…'}
    >
      {erro && <Alerta tom="perigo" titulo={erro} />}
      {!detalhe && !erro && <p role="status" className="py-8 text-center text-sm text-fg-muted">Carregando detalhe…</p>}

      {detalhe && atual && (
        <div className="space-y-5">
          {/* Situação atual */}
          <section aria-labelledby="nfe-situacao" className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <h3 id="nfe-situacao" className="text-sm font-bold text-fg-primary">Tentativa {atual.tentativa}</h3>
              <SeloSituacao situacao={atual.situacao} />
              <SeloAmbiente ambiente={atual.ambiente} />
              {atual.envioIncerto && <SeloEnvioIncerto />}
            </div>
            <AlertasDaSituacao t={atual} />
          </section>

          {/* Ações disponíveis (decididas pelo servidor) */}
          <section aria-label="Ações" className="flex flex-wrap gap-2">
            {atual.acoes.consultarStatus.permitido && (
              <Button variant="outline" size="sm" onClick={consultar} disabled={consultando} aria-busy={consultando} className="gap-1.5" data-acao="consultar-status">
                {consultando ? <Carregando rotulo="Consultando" /> : <RefreshCw size={14} aria-hidden="true" />}
                Consultar status
              </Button>
            )}
            {atual.acoes.conciliar.permitido && (
              <Button size="sm" onClick={() => setConciliando(true)} className="gap-1.5" data-acao="conciliar">
                <ShieldAlert size={14} aria-hidden="true" />
                Conciliar NF-e
              </Button>
            )}
            {atual.acoes.reenviar.permitido && (
              <Button size="sm" onClick={() => setReenviando(true)} className="gap-1.5" data-acao="reenviar">
                <RotateCcw size={14} aria-hidden="true" />
                Reenviar NF-e
              </Button>
            )}
            {atual.acoes.enviarEmail.permitido && (
              <Button variant="outline" size="sm" onClick={() => setEnviandoEmail(true)} className="gap-1.5" data-acao="enviar-email">
                <Mail size={14} aria-hidden="true" />
                Enviar por e-mail
              </Button>
            )}
            {atual.acoes.cancelar.permitido && (
              <Button size="sm" variant="destructive" onClick={() => setCancelando(true)} className="gap-1.5" data-acao="cancelar">
                <Ban size={14} aria-hidden="true" />
                Cancelar NF-e
              </Button>
            )}
          </section>
          {atual.acoes.arquivos.permitido && (
            <section aria-labelledby="nfe-arquivos" className="space-y-2" data-secao="arquivos">
              <h3 id="nfe-arquivos" className="text-sm font-bold text-fg-primary">DANFE e XML</h3>
              <div className="flex flex-wrap gap-2">
                {BOTOES_ARQUIVO.map(({ acao, rotulo, Icone }) => (
                  <Button
                    key={acao}
                    variant="outline"
                    size="sm"
                    onClick={() => void obterArquivo(acao)}
                    disabled={arquivoEmAndamento !== null}
                    aria-busy={arquivoEmAndamento === acao}
                    className="gap-1.5"
                    data-acao={acao}
                  >
                    {arquivoEmAndamento === acao ? <Carregando rotulo="Gerando" /> : <Icone size={14} aria-hidden="true" />}
                    {rotulo}
                  </Button>
                ))}
              </div>
              {atual.acoes.xmlCancelamento.permitido && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void obterArquivo('baixar-xml-cancelamento')}
                  disabled={arquivoEmAndamento !== null}
                  aria-busy={arquivoEmAndamento === 'baixar-xml-cancelamento'}
                  className="gap-1.5"
                  data-acao="baixar-xml-cancelamento"
                >
                  {arquivoEmAndamento === 'baixar-xml-cancelamento' ? <Carregando rotulo="Obtendo" /> : <FileCode size={14} aria-hidden="true" />}
                  Baixar XML do cancelamento
                </Button>
              )}
              {atual.situacao === 'CANCELADA' && (
                <p className="text-xs text-fg-muted">O DANFE desta nota sai com a marca &quot;NF-e CANCELADA&quot;.</p>
              )}
            </section>
          )}
          {indisponiveis.length > 0 && (
            <details className="text-xs text-fg-muted">
              <summary className="cursor-pointer select-none">Por que algumas ações não aparecem?</summary>
              <ul className="mt-1 space-y-0.5 pl-4">
                {indisponiveis.map((k) => <li key={k}><span className="font-semibold">{ACOES_ROTULO[k]}:</span> {atual.acoes[k].motivo}</li>)}
              </ul>
            </details>
          )}

          {/* Dados da NF-e */}
          <DadosFiscais t={atual} onCopiar={copiarChave} />

          {/* Envios por e-mail (Etapa 8) */}
          {detalhe.envios.length > 0 && (
            <section aria-labelledby="nfe-envios">
              <h3 id="nfe-envios" className="mb-2 text-sm font-bold text-fg-primary">Envios ao cliente por e-mail</h3>
              <ul className="space-y-1.5 text-xs" data-historico="envios">
                {detalhe.envios.map((e) => (
                  <li key={e.id} className="rounded-4 border border-border/70 p-2.5" data-envio={e.status}>
                    <p className="font-semibold text-fg-primary">
                      {STATUS_ENVIO[e.status]} · {e.destinatario}
                      <span className="font-normal text-fg-muted"> · {dataHora(e.criadoEm)} · {e.automatico ? 'automático' : 'manual'}{e.tipo === 'cancelamento' ? ' · cancelamento' : ''}</span>
                    </p>
                    {e.copia && <p className="text-fg-muted">Cópia oculta: {e.copia}</p>}
                    {e.status !== 'enviado' && e.resposta && <p className="text-fg-muted">Retorno: {e.resposta}</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Histórico de tentativas */}
          <section aria-labelledby="nfe-tentativas">
            <h3 id="nfe-tentativas" className="mb-2 text-sm font-bold text-fg-primary">Tentativas ({detalhe.tentativas.length})</h3>
            <ol className="space-y-2" data-historico="tentativas">
              {detalhe.tentativas.map((t) => (
                <li key={t.id} className="rounded-4 border border-border/70 p-3 text-xs" data-tentativa={t.tentativa}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-fg-primary">Tentativa {t.tentativa}</span>
                    <SeloSituacao situacao={t.situacao} />
                    <SeloAmbiente ambiente={t.ambiente} />
                    {t.envioIncerto && <SeloEnvioIncerto />}
                    <span className="text-fg-muted">· {STATUS_ROTULO[t.status]} · {dataHora(t.criadoEm)}</span>
                  </div>
                  <dl className="mt-1.5 grid grid-cols-1 gap-x-4 gap-y-0.5 text-fg-secondary sm:grid-cols-2">
                    {t.motivo && <div className="sm:col-span-2"><dt className="inline text-fg-muted">Retorno: </dt><dd className="inline">{t.motivo}</dd></div>}
                    <div><dt className="inline text-fg-muted">NF-e / série: </dt><dd className="inline font-mono">{numeroSerie(t.numero, t.serie)}</dd></div>
                    <div><dt className="inline text-fg-muted">Identificador Notaas: </dt><dd className="inline font-mono">{t.invoiceIdMascarado ?? '—'}</dd></div>
                    {t.protocolo && <div><dt className="inline text-fg-muted">Protocolo: </dt><dd className="inline font-mono">{t.protocolo}</dd></div>}
                    {t.chaveAcesso && <div className="sm:col-span-2"><dt className="inline text-fg-muted">Chave: </dt><dd className="inline break-all font-mono">{chaveEmBlocos(t.chaveAcesso)}</dd></div>}
                  </dl>
                </li>
              ))}
            </ol>
          </section>

          {/* Eventos */}
          {detalhe.eventos.length > 0 && (
            <section aria-labelledby="nfe-eventos">
              <h3 id="nfe-eventos" className="mb-2 text-sm font-bold text-fg-primary">Eventos</h3>
              <ol className="space-y-2 border-l border-border pl-4" data-historico="eventos">
                {detalhe.eventos.map((e, i) => (
                  <li key={`${e.data}-${i}`} className="relative text-xs">
                    <span aria-hidden="true" className="absolute -left-[1.3rem] top-1 h-2 w-2 rounded-full bg-border" />
                    <p className="font-semibold text-fg-primary">{EVENTOS[e.evento]}{e.tentativa ? ` · tentativa ${e.tentativa}` : ''}</p>
                    <p className="text-fg-muted">{dataHora(e.data)}{e.autor ? ` · ${e.autor}` : ''}</p>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </div>
      )}

      {detalhe && atual && conciliando && (
        <ConciliacaoDialogo
          aberto={conciliando}
          onFechar={() => setConciliando(false)}
          tentativa={atual}
          rotuloVenda={rotuloVenda}
          onConcluida={(msg) => { setConciliando(false); void depoisDeMudar(msg); }}
        />
      )}
      {detalhe && atual && cancelando && (
        <CancelamentoDialogo
          aberto={cancelando}
          onFechar={() => setCancelando(false)}
          tentativa={atual}
          rotuloVenda={rotuloVenda}
          onConcluido={(msg) => { setCancelando(false); void depoisDeMudar(msg); }}
        />
      )}
      {detalhe && atual && enviandoEmail && (
        <EmailDialogo
          aberto={enviandoEmail}
          onFechar={() => setEnviandoEmail(false)}
          tentativa={atual}
          rotuloVenda={rotuloVenda}
          emailCliente={detalhe.emailCliente}
          onConcluido={(msg) => { setEnviandoEmail(false); void depoisDeMudar(msg); }}
        />
      )}
      {detalhe && atual && reenviando && (
        <ReenvioDialogo
          aberto={reenviando}
          onFechar={() => setReenviando(false)}
          vendaId={detalhe.venda.id}
          rotuloVenda={rotuloVenda}
          anterior={atual}
          onConcluido={(msg) => { setReenviando(false); void depoisDeMudar(msg); }}
        />
      )}
    </Dialogo>
  );
}

/** Ambiente do DOCUMENTO: produção sempre em destaque (nota com valor fiscal). */
function SeloAmbiente({ ambiente }: { ambiente: string }) {
  const producao = ambiente === 'producao';
  return (
    <span
      data-ambiente={ambiente}
      className={producao
        ? 'rounded-full border border-danger/30 bg-danger-bg px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-danger'
        : 'rounded-full border border-border bg-brand-100 px-2 py-0.5 text-xs font-semibold text-fg-secondary'}
    >
      {producao ? 'Produção' : 'Homologação'}
    </span>
  );
}

/** tpAmb informado pela Notaas diferente do ambiente do documento. */
const ambienteDivergente = (t: TentativaNfeVisao) =>
  t.tpAmb !== null && t.tpAmb !== (t.ambiente === 'producao' ? 1 : 2);

function AlertasDaSituacao({ t }: { t: TentativaNfeVisao }) {
  if (ambienteDivergente(t)) {
    return (
      <Alerta tom="perigo" titulo="Ambiente divergente: novas emissões bloqueadas." icone={<ShieldAlert size={15} aria-hidden="true" />}>
        A Notaas informou {t.tpAmb === 1 ? 'PRODUÇÃO (tpAmb 1)' : 'homologação (tpAmb 2)'} para um documento de {t.ambiente === 'producao' ? 'produção' : 'homologação'}.
        Confira o ambiente do projeto no painel da Notaas e a configuração fiscal antes de qualquer nova emissão.
      </Alerta>
    );
  }
  if (t.envioIncerto) {
    return (
      <Alerta tom="atencao" titulo="Não foi possível confirmar o resultado do envio." icone={<HelpCircle size={15} aria-hidden="true" />}>
        Para evitar emissão duplicada, o sistema bloqueou um novo envio até que a situação seja conciliada.
      </Alerta>
    );
  }
  if (t.situacao === 'AUTORIZADA' && t.cancelamentoSolicitadoEm) {
    return (
      <Alerta tom="info" titulo="Cancelamento solicitado — aguardando a SEFAZ." icone={<Clock size={15} aria-hidden="true" />}>
        Pedido feito em {dataHora(t.cancelamentoSolicitadoEm)}. A NF-e continua autorizada até a SEFAZ confirmar; use &quot;Consultar status&quot;.
      </Alerta>
    );
  }
  switch (t.situacao) {
    case 'CANCELADA':
      return (
        <Alerta tom="atencao" titulo={`NF-e cancelada${t.canceladaEm ? ` em ${dataHora(t.canceladaEm)}` : ''}.`} icone={<Ban size={15} aria-hidden="true" />} />
      );
    case 'EM_PROCESSAMENTO_OU_CONCILIACAO':
      return (
        <Alerta tom="info" titulo="Envio em processamento" icone={<Loader2 size={15} aria-hidden="true" />}>
          O envio desta tentativa está em andamento. Nada deve ser reenviado; consulte a situação em alguns minutos.
        </Alerta>
      );
    case 'CONCILIACAO_NECESSARIA':
      return (
        <Alerta tom="atencao" titulo="Conciliação necessária" icone={<AlertTriangle size={15} aria-hidden="true" />}>
          O envio foi interrompido sem confirmação da Notaas. Para evitar emissão duplicada, nada será reenviado até que a situação seja conciliada.
        </Alerta>
      );
    case 'ERRO_CONFIRMADO':
      return (
        <Alerta tom="perigo" titulo="A tentativa terminou em erro." icone={<XCircle size={15} aria-hidden="true" />}>
          {t.motivo ?? 'Sem detalhe do erro.'}
        </Alerta>
      );
    case 'AUTORIZADA':
      return t.ambiente === 'producao'
        ? <Alerta tom="sucesso" titulo="NF-e autorizada pela SEFAZ (PRODUÇÃO, com valor fiscal)." icone={<CheckCircle2 size={15} aria-hidden="true" />} />
        : <Alerta tom="sucesso" titulo="NF-e autorizada pela SEFAZ (homologação, sem valor fiscal)." icone={<CheckCircle2 size={15} aria-hidden="true" />} />;
    default:
      return null;
  }
}

function DadosFiscais({ t, onCopiar }: { t: TentativaNfeVisao; onCopiar: (chave: string) => void }) {
  if (t.situacao !== 'AUTORIZADA' && t.situacao !== 'CANCELADA') return null;
  const semNumero = t.numero === null || t.serie === null;
  return (
    <section aria-labelledby="nfe-dados" className="rounded-4 border border-border/70 bg-brand-50/60 p-4" data-dados="autorizacao">
      <h3 id="nfe-dados" className="mb-2 text-sm font-bold text-fg-primary">Dados da NF-e</h3>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-xs sm:grid-cols-2">
        <div><dt className="text-fg-muted">Número</dt><dd className="font-mono font-semibold text-fg-primary">{t.numero ?? '—'}</dd></div>
        <div><dt className="text-fg-muted">Série</dt><dd className="font-mono font-semibold text-fg-primary">{t.serie ?? '—'}</dd></div>
        <div className="sm:col-span-2">
          <dt className="text-fg-muted">Chave de acesso</dt>
          <dd className="flex items-start gap-2">
            <span className="break-all font-mono font-semibold text-fg-primary" data-chave>{chaveEmBlocos(t.chaveAcesso)}</span>
            {t.chaveAcesso && (
              <button
                type="button"
                onClick={() => onCopiar(t.chaveAcesso!)}
                aria-label="Copiar chave de acesso"
                className="shrink-0 rounded-2 p-1 text-fg-muted transition-colors hover:bg-brand-100 hover:text-fg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-9/40"
              >
                <Copy size={14} aria-hidden="true" />
              </button>
            )}
          </dd>
        </div>
        <div><dt className="text-fg-muted">Protocolo</dt><dd className="font-mono text-fg-primary">{t.protocolo ?? '—'}</dd></div>
        <div><dt className="text-fg-muted">Data de emissão</dt><dd className="text-fg-primary">{dataHora(t.emitidaEm)}</dd></div>
        <div><dt className="text-fg-muted">cStat</dt><dd className="font-mono text-fg-primary">{t.codigoStatus ?? '—'}</dd></div>
        <div>
          <dt className="text-fg-muted">Ambiente (Notaas)</dt>
          <dd className={ambienteDivergente(t) ? 'font-semibold text-danger' : 'text-fg-primary'} data-tp-amb={t.tpAmb ?? 'nao-informado'}>
            {t.tpAmb === 2 ? 'Homologação (tpAmb 2)' : t.tpAmb === 1 ? 'PRODUÇÃO (tpAmb 1)' : 'Não informado — use "Consultar status"'}
          </dd>
        </div>
        <div><dt className="text-fg-muted">Valor</dt><dd className="font-mono text-fg-primary">{moeda(t.valorTotal)}</dd></div>
        {t.situacao === 'AUTORIZADA' && t.prazoCancelamentoAte && (
          <div><dt className="text-fg-muted">Prazo para cancelar</dt><dd className="text-fg-primary" data-prazo-cancelamento>{dataHora(t.prazoCancelamentoAte)}</dd></div>
        )}
        {t.canceladaEm && (
          <div><dt className="text-fg-muted">Cancelada em</dt><dd className="text-fg-primary" data-cancelada-em>{dataHora(t.canceladaEm)}</dd></div>
        )}
        {t.motivo && <div className="sm:col-span-2"><dt className="text-fg-muted">xMotivo</dt><dd className="text-fg-primary">{t.motivo}</dd></div>}
      </dl>
      {semNumero && (
        <p className="mt-2 text-xs text-fg-muted" data-aviso="sem-numero">
          Número e série ainda não informados pela Notaas (o aviso de autorização não traz esses dados). Use &quot;Consultar status&quot; para completar.
        </p>
      )}
    </section>
  );
}
