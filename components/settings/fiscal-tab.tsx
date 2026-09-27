'use client';

import * as React from 'react';
import {
  Building2,
  FileText,
  KeyRound,
  PlugZap,
  Save,
  FlaskConical,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Lock,
  RefreshCw,
} from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import { toast } from '@/lib/toast';
import { dateTimeBR, dateBR } from '@/lib/utils/format';
import { maskCNPJ, maskCEP, maskPhone } from '@/lib/utils/masks-and-validators';
import { CRT_OPCOES, UFS } from '@/lib/validators/fiscal';
import {
  getConfiguracaoFiscalAction,
  salvarConfiguracaoFiscalAction,
  testarConfiguracaoFiscalAction,
} from '@/app/actions/fiscal';
import {
  FORM_FISCAL_VAZIO,
  type ConfiguracaoFiscalForm,
  type ConfiguracaoFiscalView,
} from '@/components/fiscal/types';

const inputCls =
  'h-10 w-full rounded-3 border border-border bg-surface px-3 text-xs xl:text-[13px] text-fg-primary focus:border-accent-9 disabled:opacity-60 disabled:cursor-not-allowed';
const labelCls = 'block text-[9pt] font-bold text-fg-primary mb-1';

// Máscara só de exibição; o servidor normaliza para dígitos antes de gravar.
function formComMascara(form: ConfiguracaoFiscalForm): ConfiguracaoFiscalForm {
  return {
    ...form,
    cnpj: form.cnpj ? maskCNPJ(form.cnpj) : '',
    cep: form.cep ? maskCEP(form.cep) : '',
    telefone: form.telefone ? maskPhone(form.telefone) : '',
  };
}

function Secao({
  icon: Icon,
  titulo,
  descricao,
  children,
}: {
  icon: React.ElementType;
  titulo: string;
  descricao: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-4 border border-border/80 bg-surface p-4 xl:p-5 space-y-4">
      <header className="flex items-start gap-2.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-3 bg-brand-100 text-accent-9">
          <Icon size={16} strokeWidth={1.75} />
        </span>
        <div>
          <h3 className="text-sm font-bold text-fg-primary">{titulo}</h3>
          <p className="text-xs text-fg-muted">{descricao}</p>
        </div>
      </header>
      {children}
    </section>
  );
}

function Campo({
  id,
  label,
  erro,
  className,
  children,
}: {
  id: string;
  label: string;
  erro?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={className}>
      <label htmlFor={id} className={labelCls}>
        {label}
      </label>
      {children}
      {erro && <p className="mt-1 text-[8.5pt] font-semibold text-red-600 dark:text-red-400">{erro}</p>}
    </div>
  );
}

function Selo({ tom, children }: { tom: 'ok' | 'alerta' | 'erro' | 'neutro'; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded px-2 py-0.5 text-[8.5pt] font-black uppercase',
        tom === 'ok' && 'bg-green-500/15 text-green-700 dark:text-green-400',
        tom === 'alerta' && 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
        tom === 'erro' && 'bg-red-500/15 text-red-700 dark:text-red-400',
        tom === 'neutro' && 'bg-brand-200 text-fg-muted',
      )}
    >
      {children}
    </span>
  );
}

export function FiscalTab() {
  const [view, setView] = React.useState<ConfiguracaoFiscalView | null>(null);
  const [form, setForm] = React.useState<ConfiguracaoFiscalForm>(FORM_FISCAL_VAZIO);
  const [erros, setErros] = React.useState<Record<string, string>>({});
  const [carregando, setCarregando] = React.useState(true);
  const [erroCarga, setErroCarga] = React.useState<string | null>(null);
  const [salvando, setSalvando] = React.useState(false);
  const [testando, setTestando] = React.useState(false);

  const aplicaView = React.useCallback((v: ConfiguracaoFiscalView) => {
    setView(v);
    setForm(formComMascara(v.form));
    setErros({});
  }, []);

  const carrega = React.useCallback(async () => {
    setCarregando(true);
    setErroCarga(null);
    const res = await getConfiguracaoFiscalAction();
    if (res.success) aplicaView(res.data);
    else setErroCarga(res.error);
    setCarregando(false);
  }, [aplicaView]);

  // Carga inicial: o estado só muda quando a resposta chega (o `carregando`
  // já nasce true). `carrega` fica para o botão "Tentar novamente".
  React.useEffect(() => {
    let ativo = true;
    getConfiguracaoFiscalAction().then((res) => {
      if (!ativo) return;
      if (res.success) aplicaView(res.data);
      else setErroCarga(res.error);
      setCarregando(false);
    });
    return () => {
      ativo = false;
    };
  }, [aplicaView]);

  const original = React.useMemo(() => (view ? formComMascara(view.form) : null), [view]);
  const alterado = React.useMemo(
    () => !original || (Object.keys(form) as (keyof ConfiguracaoFiscalForm)[]).some((k) => form[k] !== original[k]),
    [form, original],
  );

  const set = (campo: keyof ConfiguracaoFiscalForm, mascara?: (v: string) => string) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      const valor = mascara ? mascara(e.target.value) : e.target.value;
      setForm((f) => ({ ...f, [campo]: valor }));
      if (erros[campo]) setErros((er) => ({ ...er, [campo]: '' }));
    };

  const handleSalvar = async (e: React.FormEvent) => {
    e.preventDefault();
    setSalvando(true);
    const res = await salvarConfiguracaoFiscalAction({ ...form, ambiente: 'homologacao' });
    setSalvando(false);
    if (res.success) {
      aplicaView(res.data);
      toast.success('Configuração fiscal salva.', {
        description: 'Rode "Testar configuração" para a pré-validação.',
      });
    } else {
      setErros(res.fieldErrors ?? {});
      toast.error('Não foi possível salvar.', { description: res.error });
    }
  };

  const handleTestar = async () => {
    setTestando(true);
    const res = await testarConfiguracaoFiscalAction();
    setTestando(false);
    if (res.success) {
      aplicaView(res.data);
      if (res.data.ultimoTesteResultado?.ok) {
        toast.success('Pré-validação concluída.', {
          description: 'Dados e autenticação básica ok. A validação completa será feita por emissão controlada em homologação.',
        });
      } else {
        toast.error('A pré-validação encontrou pendências.', { description: 'Veja o detalhe em Integração Notaas.' });
      }
    } else {
      toast.error('Não foi possível testar.', { description: res.error });
    }
  };

  if (carregando) {
    return (
      <div className="flex min-h-[400px] items-center justify-center gap-2 text-xs text-fg-muted">
        <RefreshCw size={16} className="animate-spin" /> Carregando configuração fiscal…
      </div>
    );
  }

  if (erroCarga || !view) {
    return (
      <div className="flex min-h-[400px] flex-col items-center justify-center gap-3 text-center">
        <XCircle size={28} className="text-red-500" />
        <p className="text-sm font-semibold text-fg-primary">{erroCarga ?? 'Falha ao carregar.'}</p>
        <button
          type="button"
          onClick={carrega}
          className="rounded-3 border border-border px-3 py-2 text-xs font-semibold text-fg-primary hover:bg-brand-100 cursor-pointer"
        >
          Tentar novamente
        </button>
      </div>
    );
  }

  const teste = view.ultimoTesteResultado;

  return (
    <form onSubmit={handleSalvar} className="space-y-5 text-xs xl:text-[13px]">
      {/* Cabeçalho e ações */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-base font-bold text-fg-primary">Configurações Fiscais — NF-e</h2>
          <p className="text-xs text-fg-muted">
            Dados do emitente usados na emissão de NF-e (modelo 55) pela Notaas. Credenciais ficam somente no servidor.
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <button
            type="button"
            onClick={handleTestar}
            disabled={testando || salvando || alterado || !view.id}
            title={alterado ? 'Salve as alterações antes de testar' : undefined}
            className="inline-flex items-center gap-2 rounded-3 border border-border bg-surface px-3.5 py-2 text-xs font-semibold text-fg-primary hover:bg-brand-100 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            <FlaskConical size={15} className={cn(testando && 'animate-pulse')} />
            {testando ? 'Testando…' : 'Testar configuração'}
          </button>
          <button
            type="submit"
            disabled={salvando || testando || !alterado}
            className="inline-flex items-center gap-2 rounded-3 bg-accent-9 px-3.5 py-2 text-xs font-semibold text-white hover:bg-accent-10 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            <Save size={15} />
            {salvando ? 'Salvando…' : 'Salvar'}
          </button>
        </div>
      </div>

      {/* Integração Notaas */}
      <Secao icon={PlugZap} titulo="Integração Notaas" descricao="Situação da integração. A API key nunca é exibida.">
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div>
            <dt className="text-[8.5pt] font-bold uppercase text-fg-muted">Status</dt>
            <dd className="mt-1">
              {view.integracaoConfigurada ? <Selo tom="ok">Configurada</Selo> : <Selo tom="erro">Não configurada</Selo>}
            </dd>
          </div>
          <div>
            <dt className="text-[8.5pt] font-bold uppercase text-fg-muted">Ambiente</dt>
            <dd className="mt-1">
              <Selo tom="alerta">{view.ambiente === 'producao' ? 'Produção' : 'Homologação'}</Selo>
            </dd>
          </div>
          <div>
            <dt className="text-[8.5pt] font-bold uppercase text-fg-muted">Configuração</dt>
            <dd className="mt-1 flex flex-wrap gap-1">
              {view.configuracaoValidada ? (
                <Selo tom="ok">Validada</Selo>
              ) : teste?.ok ? (
                <Selo tom="alerta">Pré-validada</Selo>
              ) : (
                <Selo tom="alerta">Pendente</Selo>
              )}
            </dd>
          </div>
          <div>
            <dt className="text-[8.5pt] font-bold uppercase text-fg-muted">Última validação</dt>
            <dd className="mt-1 font-semibold text-fg-primary tabular-nums">
              {view.validadaEm ? dateTimeBR(view.validadaEm) : view.ultimoTesteEm ? `Pré: ${dateTimeBR(view.ultimoTesteEm)}` : '—'}
            </dd>
          </div>
        </dl>

        {teste && (
          <div className="rounded-3 border border-border/80 bg-brand-50 p-3 space-y-1.5">
            <p className="text-[8.5pt] font-bold uppercase text-fg-muted">
              Última pré-validação · {dateTimeBR(teste.testadoEm)}
              {teste.apiKeyMascarada && <span className="ml-2 font-mono normal-case">{teste.apiKeyMascarada}</span>}
            </p>
            <ul className="space-y-1">
              {teste.verificacoes.map((v) => (
                <li key={v.id} className="flex items-start gap-2 text-fg-primary">
                  {v.ok ? (
                    <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-green-600" />
                  ) : (
                    <XCircle size={14} className="mt-0.5 shrink-0 text-red-600" />
                  )}
                  <span>{v.mensagem}</span>
                </li>
              ))}
            </ul>
            {teste.webhookSecretConfigurado === false && (
              <p className="flex items-start gap-2 text-amber-700 dark:text-amber-400">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                NOTAAS_WEBHOOK_SECRET não configurado: o webhook recusará as entregas até ele existir.
              </p>
            )}
          </div>
        )}
        <p className="text-[8.5pt] text-fg-muted">
          &quot;Testar configuração&quot; é uma pré-validação: confere os dados do emitente e a autenticação básica com a
          Notaas, sem emitir NF-e. Ela não comprova emitente, certificado nem regras fiscais — a validação completa será
          feita por uma emissão controlada em homologação, na próxima etapa.
        </p>
      </Secao>

      {/* Empresa emitente */}
      <Secao icon={Building2} titulo="Empresa Emitente" descricao="Dados cadastrais que saem no grupo emit da NF-e.">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Campo id="cnpj" label="CNPJ: *" erro={erros.cnpj}>
            <input id="cnpj" className={cn(inputCls, 'font-mono')} value={form.cnpj} onChange={set('cnpj', maskCNPJ)} inputMode="numeric" />
          </Campo>
          <Campo id="razaoSocial" label="Razão Social: *" erro={erros.razaoSocial} className="lg:col-span-2">
            <input id="razaoSocial" className={inputCls} value={form.razaoSocial} onChange={set('razaoSocial')} maxLength={60} />
          </Campo>
          <Campo id="nomeFantasia" label="Nome Fantasia:" erro={erros.nomeFantasia}>
            <input id="nomeFantasia" className={inputCls} value={form.nomeFantasia} onChange={set('nomeFantasia')} />
          </Campo>
          <Campo id="inscricaoEstadual" label="Inscrição Estadual: *" erro={erros.inscricaoEstadual}>
            <input id="inscricaoEstadual" className={inputCls} value={form.inscricaoEstadual} onChange={set('inscricaoEstadual')} placeholder="Somente dígitos ou ISENTO" />
          </Campo>
          <Campo id="inscricaoMunicipal" label="Inscrição Municipal:" erro={erros.inscricaoMunicipal}>
            <input id="inscricaoMunicipal" className={inputCls} value={form.inscricaoMunicipal} onChange={set('inscricaoMunicipal')} />
          </Campo>
          <Campo id="crt" label="CRT / Regime Tributário: *" erro={erros.crt} className="lg:col-span-2">
            <select id="crt" className={inputCls} value={form.crt} onChange={set('crt')}>
              <option value="">Selecione…</option>
              {CRT_OPCOES.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </Campo>

          <Campo id="cep" label="CEP: *" erro={erros.cep}>
            <input id="cep" className={cn(inputCls, 'font-mono')} value={form.cep} onChange={set('cep', maskCEP)} inputMode="numeric" />
          </Campo>
          <Campo id="logradouro" label="Logradouro: *" erro={erros.logradouro} className="lg:col-span-2">
            <input id="logradouro" className={inputCls} value={form.logradouro} onChange={set('logradouro')} />
          </Campo>
          <Campo id="numero" label="Número: *" erro={erros.numero}>
            <input id="numero" className={inputCls} value={form.numero} onChange={set('numero')} />
          </Campo>
          <Campo id="complemento" label="Complemento:" erro={erros.complemento}>
            <input id="complemento" className={inputCls} value={form.complemento} onChange={set('complemento')} />
          </Campo>
          <Campo id="bairro" label="Bairro: *" erro={erros.bairro}>
            <input id="bairro" className={inputCls} value={form.bairro} onChange={set('bairro')} />
          </Campo>
          <Campo id="cidade" label="Município: *" erro={erros.cidade}>
            <input id="cidade" className={inputCls} value={form.cidade} onChange={set('cidade')} />
          </Campo>
          <div className="grid grid-cols-[1fr_5rem] gap-3">
            <Campo id="codigoMunicipioIbge" label="Cód. IBGE: *" erro={erros.codigoMunicipioIbge}>
              <input
                id="codigoMunicipioIbge"
                className={cn(inputCls, 'font-mono')}
                value={form.codigoMunicipioIbge}
                onChange={set('codigoMunicipioIbge', (v) => v.replace(/\D/g, '').slice(0, 7))}
                inputMode="numeric"
              />
            </Campo>
            <Campo id="uf" label="UF: *" erro={erros.uf}>
              <select id="uf" className={inputCls} value={form.uf} onChange={set('uf')}>
                <option value="">—</option>
                {UFS.map((uf) => (
                  <option key={uf} value={uf}>
                    {uf}
                  </option>
                ))}
              </select>
            </Campo>
          </div>

          <Campo id="emailFiscal" label="E-mail Fiscal:" erro={erros.emailFiscal} className="lg:col-span-2">
            <input id="emailFiscal" type="email" className={cn(inputCls, 'lowercase')} value={form.emailFiscal} onChange={set('emailFiscal')} />
          </Campo>
          <Campo id="telefone" label="Telefone:" erro={erros.telefone}>
            <input id="telefone" className={inputCls} value={form.telefone} onChange={set('telefone', maskPhone)} inputMode="tel" />
          </Campo>
        </div>
      </Secao>

      {/* NF-e */}
      <Secao icon={FileText} titulo="NF-e" descricao="Parâmetros padrão de emissão.">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Campo id="modelo" label="Modelo:">
            <input id="modelo" className={inputCls} value="55 — NF-e" disabled />
          </Campo>
          <Campo id="serieNfe" label="Série: *" erro={erros.serieNfe}>
            <input
              id="serieNfe"
              className={cn(inputCls, 'font-mono')}
              value={form.serieNfe}
              onChange={set('serieNfe', (v) => v.replace(/\D/g, '').slice(0, 3))}
              inputMode="numeric"
            />
          </Campo>
          <Campo id="naturezaOperacaoPadrao" label="Natureza da Operação Padrão: *" erro={erros.naturezaOperacaoPadrao} className="lg:col-span-2">
            <input id="naturezaOperacaoPadrao" className={inputCls} value={form.naturezaOperacaoPadrao} onChange={set('naturezaOperacaoPadrao')} maxLength={60} />
          </Campo>
        </div>

        <fieldset>
          <legend className={labelCls}>Ambiente:</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="flex items-center gap-2.5 rounded-3 border border-accent-9/60 bg-accent-9/5 p-2.5 font-semibold text-fg-primary">
              <input type="radio" name="ambiente" checked readOnly className="h-4 w-4" />
              Homologação
              <span className="font-normal text-fg-muted">— notas sem valor fiscal</span>
            </label>
            <label className="flex items-center gap-2.5 rounded-3 border border-border bg-brand-50 p-2.5 text-fg-muted cursor-not-allowed">
              <input type="radio" name="ambiente" disabled className="h-4 w-4" />
              <Lock size={13} />
              Produção
              <span className="font-normal">— liberada em etapa posterior, após validação e confirmação explícita</span>
            </label>
          </div>
        </fieldset>
      </Secao>

      {/* Certificado A1 */}
      <Secao
        icon={KeyRound}
        titulo="Certificado Digital A1"
        descricao="Gerenciado diretamente no painel da Notaas. O arquivo e a senha nunca passam pelo navegador nem pelo banco deste sistema."
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <p className={labelCls}>Status:</p>
            {view.certificadoStatus ? <Selo tom="ok">{view.certificadoStatus}</Selo> : <Selo tom="neutro">Painel da Notaas</Selo>}
          </div>
          <div>
            <p className={labelCls}>Validade:</p>
            <p className="font-semibold text-fg-primary tabular-nums">
              {view.certificadoValidade ? dateBR(view.certificadoValidade) : '—'}
            </p>
          </div>
        </div>
        <p className="flex items-start gap-2 text-[8.5pt] text-fg-muted">
          <KeyRound size={13} className="mt-0.5 shrink-0" />
          Cadastre ou renove o certificado A1 (.pfx/.p12) no painel da Notaas, no projeto usado pela API key de
          homologação. Este sistema não recebe nem armazena o certificado.
        </p>
      </Secao>
    </form>
  );
}
