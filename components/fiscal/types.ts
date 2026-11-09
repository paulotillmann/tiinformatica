import type { AmbienteFiscal } from '@/db/schema/fiscal';

/** Campos editáveis da Configuração Fiscal, como strings de formulário. */
export interface ConfiguracaoFiscalForm {
  cnpj: string;
  razaoSocial: string;
  nomeFantasia: string;
  inscricaoEstadual: string;
  inscricaoMunicipal: string;
  crt: string;
  serieNfe: string;
  naturezaOperacaoPadrao: string;
  cep: string;
  logradouro: string;
  numero: string;
  complemento: string;
  bairro: string;
  cidade: string;
  codigoMunicipioIbge: string;
  uf: string;
  emailFiscal: string;
  telefone: string;
}

export interface VerificacaoFiscal {
  id: string;
  ok: boolean;
  mensagem: string;
}

/**
 * Resultado de "Testar configuração", já sem nenhum segredo. `escopo:
 * 'preliminar'` = dados locais + autenticação básica na Notaas; a validação
 * completa só acontece com a emissão controlada em homologação (Parte 2).
 */
export interface ResultadoTesteFiscal {
  escopo: 'preliminar';
  ok: boolean;
  verificacoes: VerificacaoFiscal[];
  apiKeyMascarada: string | null;
  webhookSecretConfigurado: boolean | null;
  /** A Edge confere o ambiente do projeto na Notaas (token de organização). */
  conferenciaAmbienteNotaas?: boolean | null;
  testadoEm: string;
}

/** O que a tela recebe do servidor: dados do emitente + estado da integração. */
export interface ConfiguracaoFiscalView {
  id: string | null;
  form: ConfiguracaoFiscalForm;
  ambiente: AmbienteFiscal;
  certificadoStatus: string | null;
  certificadoValidade: string | null;
  configuracaoValidada: boolean;
  validadaEm: string | null;
  ultimoTesteEm: string | null;
  ultimoTesteResultado: ResultadoTesteFiscal | null;
  updatedAt: string | null;
  /** O servidor tem FISCAL_EDGE_SECRET para falar com as Edge Functions. */
  integracaoConfigurada: boolean;
  /** Trava NFE_PRODUCAO_AUTORIZADA do Worker (sem ela, não se muda para produção). */
  producaoAutorizada: boolean;
}

/** Texto que a pessoa digita para confirmar a troca de ambiente. */
export const CONFIRMACAO_AMBIENTE: Record<AmbienteFiscal, string> = {
  producao: 'PRODUCAO',
  homologacao: 'HOMOLOGACAO',
};

export type AcaoFiscalResultado<T = undefined> =
  | ({ success: true } & (T extends undefined ? object : { data: T }))
  | { success: false; error: string; fieldErrors?: Record<string, string> };

export const FORM_FISCAL_VAZIO: ConfiguracaoFiscalForm = {
  cnpj: '',
  razaoSocial: '',
  nomeFantasia: '',
  inscricaoEstadual: '',
  inscricaoMunicipal: '',
  crt: '',
  serieNfe: '1',
  naturezaOperacaoPadrao: 'VENDA DE MERCADORIA',
  cep: '',
  logradouro: '',
  numero: '',
  complemento: '',
  bairro: '',
  cidade: '',
  codigoMunicipioIbge: '',
  uf: '',
  emailFiscal: '',
  telefone: '',
};
