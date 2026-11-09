// Preparação da NF-e modelo 55 a partir de uma venda:
//   origem (linhas reais do banco) → snapshot → validações → payload Notaas → hash
//
// Função pura: não lê banco, não lê env, não chama rede. Quem carrega a
// origem é `carregarOrigemVenda` (nfe-origem.ts); quem grava e envia são as
// etapas seguintes. A mesma origem gera sempre o mesmo snapshot, o mesmo
// payload e o mesmo hash.
//
// Regra de ouro: nenhum dado fiscal é inventado. NCM, CFOP, CSOSN, CST
// PIS/COFINS, indicador de IE, consumidor final, presença do comprador e tipo
// de PIX vêm do cadastro ou de RegrasOperacaoNfe; faltando, é BLOQUEIO.
//
// Contrato: POST /nfe/emitir da Notaas (docs.notaas.com.br/docs/nfe/endpoints,
// conferido em 27/09/2026). Ambiente, número, série e chave de idempotência
// NÃO vão no payload — a Notaas não tem esses campos.

import { createHash } from 'node:crypto';
import type { Venda, VendaItem } from '@/db/schema/vendas';
import type { Cliente } from '@/db/schema/clientes';
import type { Produto } from '@/db/schema/produtos';
import type { FormaPagamento } from '@/db/schema/formas-pagamento';
import type { FiscalConfiguracao } from '@/db/schema/fiscal';
import { UF_CODIGO_IBGE } from '@/lib/validators/fiscal';
import { isValidCNPJ, isValidCPF } from '@/lib/utils/masks-and-validators';
import {
  centavos,
  milesimos,
  ratear,
  reais,
  textoCentavos,
  textoMilesimos,
  unidades,
  valorBrutoCentavos,
} from './nfe-valores';
import { tPagDaForma, type TipoPix } from './nfe-pagamento';

// ── Entrada ──────────────────────────────────────────────────────────────────
// Recortes das linhas reais (tipos inferidos do schema Drizzle).

export type VendaOrigem = Pick<
  Venda,
  | 'id' | 'numero' | 'tipo' | 'status' | 'ativo' | 'clienteId' | 'formaPagamentoId'
  | 'subtotal' | 'descontoValor' | 'acrescimo' | 'valorFrete' | 'valorTotal' | 'finalidadeCompra'
>;
export type ClienteOrigem = Pick<
  Cliente,
  | 'id' | 'tipoPessoa' | 'nomeRazaoSocial' | 'cpfCnpj' | 'rgIe' | 'contribuinte'
  | 'cep' | 'endereco' | 'numero' | 'complemento' | 'bairro' | 'cidade' | 'estado' | 'ibge' | 'email'
>;
export type ItemOrigem = Pick<
  VendaItem,
  | 'id' | 'ordem' | 'produtoId' | 'produtoDescricao' | 'produtoUnidade'
  | 'quantidade' | 'precoUnitario' | 'descontoItemValor' | 'valorTotalItem'
>;
export type ProdutoOrigem = Pick<
  Produto,
  'id' | 'codigo' | 'codigoEan' | 'ncm' | 'cest' | 'csosn' | 'cfop' | 'cstPisCofins' | 'origem'
>;
export type FormaPagamentoOrigem = Pick<FormaPagamento, 'id' | 'nome' | 'tipo'>;
export type EmitenteOrigem = Pick<
  FiscalConfiguracao,
  | 'id' | 'ativo' | 'ambiente' | 'cnpj' | 'razaoSocial' | 'inscricaoEstadual' | 'crt'
  | 'serieNfe' | 'naturezaOperacaoPadrao' | 'uf' | 'codigoMunicipioIbge'
>;

export interface OrigemVendaNfe {
  venda: VendaOrigem;
  cliente: ClienteOrigem | null;
  itens: Array<{ item: ItemOrigem; produto: ProdutoOrigem | null }>;
  formaPagamento: FormaPagamentoOrigem | null;
  emitente: EmitenteOrigem | null;
}

/**
 * Decisões fiscais da operação que não estão no cadastro (ver nfe-regras.ts).
 * Faltando, a preparação bloqueia. Não há default aqui de propósito: a Notaas
 * assume presencaComprador = 1 quando omitido, e isso seria decidir no
 * silêncio. O consumidor final (indFinal) NÃO vem daqui: sai da finalidade da
 * compra gravada na venda (ver `consumidorFinalDaFinalidade`).
 */
export interface RegrasOperacaoNfe {
  /** indPres: 0,1,2,3,4,5,9 (tabela da Notaas/SEFAZ). */
  presencaComprador?: 0 | 1 | 2 | 3 | 4 | 5 | 9;
  /** indIntermed: obrigatório quando presencaComprador ∈ {2,3,4,9}. */
  indicadorIntermediador?: 0 | 1;
  /** tPag do PIX: 17 (dinâmico) ou 20 (estático). */
  tipoPix?: TipoPix;
}

// ── Saída ────────────────────────────────────────────────────────────────────

export interface Ocorrencia {
  codigo: string;
  mensagem: string;
  campo?: string;
  /** Posição do item (1-based, na ordem da venda), quando for de item. */
  item?: number;
}

export interface PreparacaoNfe {
  snapshot: SnapshotNfe;
  /** null enquanto houver bloqueio. */
  payload: PayloadNotaasNfe | null;
  /** SHA-256 hex do payload canônico; null enquanto houver bloqueio. */
  payloadHash: string | null;
  bloqueios: Ocorrencia[];
  avisos: Ocorrencia[];
}

// Snapshot: o que foi usado para montar a nota, já normalizado. Valores em
// texto com casas fixas (exatos). Sem segredos: nada de API key, certificado,
// senha ou token existe nas linhas de origem, e o snapshot só copia campos
// listados aqui.
export interface SnapshotNfe {
  versao: 1;
  origem: { tipo: 'venda'; id: string; numero: number | null; tipoVenda: string; status: string };
  emitente: {
    configuracaoId: string;
    ambiente: string;
    cnpj: string;
    razaoSocial: string;
    inscricaoEstadual: string;
    crt: number;
    uf: string;
    codigoMunicipioIbge: string;
    serie: number;
    naturezaOperacao: string;
  } | null;
  destinatario: {
    clienteId: string;
    tipoPessoa: string;
    documento: string;
    nome: string;
    inscricaoEstadual: string | null;
    contribuinte: boolean | null;
    indicadorIE: 1 | 2 | 9 | null;
    email: string | null;
    endereco: {
      logradouro: string;
      numero: string;
      complemento: string | null;
      bairro: string;
      cidade: string;
      uf: string;
      codigoMunicipioIbge: string;
      cep: string | null;
    };
  } | null;
  itens: Array<{
    posicao: number;
    vendaItemId: string;
    produtoId: string;
    codigo: string | null;
    descricao: string;
    unidade: string;
    quantidade: string | null;
    valorUnitario: string | null;
    valorBruto: string | null;
    descontoItem: string | null;
    descontoRateado: string | null;
    outrasDespesas: string | null;
    ean: string | null;
    fiscal: {
      ncm: string | null;
      cfop: string | null;
      csosn: string | null;
      cstPis: string | null;
      cstCofins: string | null;
      cest: string | null;
      origem: string | null;
    };
  }>;
  pagamento: {
    formaPagamentoId: string;
    nome: string;
    tipoCadastro: string | null;
    tPag: string | null;
    valor: string | null;
  } | null;
  totais: {
    produtos: string | null;
    descontoItens: string | null;
    descontoGeral: string | null;
    acrescimo: string | null;
    frete: string | null;
    total: string | null;
  };
  operacao: {
    destino: 'interna' | 'interestadual' | null;
    finalidadeCompra: 'USO_PROPRIO' | 'REVENDA' | null;
    consumidorFinal: 0 | 1 | null;
    presencaComprador: number | null;
    indicadorIntermediador: 0 | 1 | null;
  };
}

// Payload: SOMENTE campos do contrato de POST /nfe/emitir.
export interface PayloadNotaasNfe {
  modelo: 55;
  naturezaOperacao: string;
  tipoOperacao: 1;
  finalidade: 1;
  destinoOperacao: 1;
  consumidorFinal: 0 | 1;
  presencaComprador: number;
  indicadorIntermediador?: 0 | 1;
  dest: {
    cnpj?: string;
    cpf?: string;
    nome: string;
    ie?: string;
    indicadorIE: 1 | 2 | 9;
    email?: string;
    endereco: {
      logradouro: string;
      numero: string;
      complemento?: string;
      bairro: string;
      codigoMunicipio: number;
      cidade: string;
      uf: string;
      cep?: string;
    };
  };
  items: Array<{
    codigo: string;
    descricao: string;
    ncm: string;
    cfop: string;
    unidade: string;
    quantidade: number;
    valorUnitario: number;
    valorTotal: number;
    ean?: string;
    csosn: string;
    cstPis: string;
    cstCofins: string;
    cest?: string;
    desconto?: number;
    outrasDespesas?: number;
  }>;
  pagamentos: Array<{ tipoPagamento: string; valor: number }>;
  infCpl?: string;
}

// ── Constantes fiscais ───────────────────────────────────────────────────────

/**
 * SEFAZ, rejeição 598: com tpAmb = 2 o xNome do destinatário TEM de ser este
 * literal. A documentação da Notaas não diz que faz a troca, então fazemos no
 * payload (nunca no cadastro).
 */
export const NOME_DESTINATARIO_HOMOLOGACAO = 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL';

// CSOSN válidos para CRT 1 (Simples Nacional).
const CSOSN_VALIDOS = new Set(['101', '102', '103', '201', '202', '203', '300', '400', '500', '900']);
// Estes exigem dados que o cadastro não tem (crédito do SN, base/alíquota de ST).
const CSOSN_EXIGE_DADOS_AUSENTES = new Set(['101', '201', '202', '203', '900']);

// CST PIS/COFINS de saída.
const CST_PIS_COFINS_SAIDA = new Set(['01', '02', '03', '04', '05', '06', '07', '08', '09', '49', '99']);
// Estes exigem alíquota (ou base por quantidade), e o sistema não guarda
// alíquota de PIS/COFINS — mesmo "zero" teria de ser decidido pelo contador.
const CST_PIS_COFINS_EXIGE_ALIQUOTA = new Set(['01', '02', '03', '49', '99']);

const PRESENCA_VALIDAS = new Set([0, 1, 2, 3, 4, 5, 9]);
const PRESENCA_EXIGE_INTERMEDIADOR = new Set([2, 3, 4, 9]);
export const STATUS_VENDA_EMITIVEL = new Set(['APROVADA', 'FATURADA']);
export const TIPO_VENDA_EMITIVEL = new Set(['PRE_VENDA', 'VENDA']);
const MAX_ITENS_NFE = 990;

// ── Utilitários ──────────────────────────────────────────────────────────────

const digitos = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '');
const texto = (v: string | null | undefined) => (v ?? '').replace(/\s+/g, ' ').trim();
const opcional = (v: string | null | undefined) => texto(v) || null;
/** Aceita só dígitos e separadores de máscara (ponto, traço, barra, espaço). */
const soMascaraNumerica = (v: string) => /^[\d.\-/\s]*$/.test(v);

/** Dígito verificador GTIN-8/12/13/14. */
function gtinValido(codigo: string): boolean {
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(codigo)) return false;
  const nums = codigo.split('').map(Number);
  const dv = nums.pop()!;
  const soma = nums.reverse().reduce((acc, n, i) => acc + n * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (soma % 10)) % 10 === dv;
}

/** JSON com chaves ordenadas em todos os níveis; `undefined` some. */
export function jsonCanonico(valor: unknown): string {
  if (valor === null || typeof valor !== 'object') {
    if (typeof valor === 'number' && !Number.isFinite(valor)) {
      throw new Error('jsonCanonico: número não finito');
    }
    return JSON.stringify(valor);
  }
  if (Array.isArray(valor)) return `[${valor.map(jsonCanonico).join(',')}]`;
  const obj = valor as Record<string, unknown>;
  const pares = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${jsonCanonico(obj[k])}`);
  return `{${pares.join(',')}}`;
}

/** SHA-256 (hex minúsculo) da forma canônica do payload. */
export function hashPayload(payload: PayloadNotaasNfe): string {
  return createHash('sha256').update(jsonCanonico(payload), 'utf8').digest('hex');
}

// ── Preparação ───────────────────────────────────────────────────────────────

/**
 * indFinal pela finalidade da compra (decisão do contador, 05/10/2026):
 * uso próprio = consumidor final (1); revenda = não consumidor final (0).
 * Sem finalidade (ou valor desconhecido) = null, e a preparação bloqueia.
 */
export function consumidorFinalDaFinalidade(finalidade: string | null): 0 | 1 | null {
  if (finalidade === 'USO_PROPRIO') return 1;
  if (finalidade === 'REVENDA') return 0;
  return null;
}

export function prepararNfeVenda(origem: OrigemVendaNfe, regras: RegrasOperacaoNfe): PreparacaoNfe {
  const bloqueios: Ocorrencia[] = [];
  const avisos: Ocorrencia[] = [];
  const bloqueia = (codigo: string, mensagem: string, extra: Partial<Ocorrencia> = {}) =>
    bloqueios.push({ codigo, mensagem, ...extra });
  const avisa = (codigo: string, mensagem: string, extra: Partial<Ocorrencia> = {}) =>
    avisos.push({ codigo, mensagem, ...extra });

  const { venda, cliente, formaPagamento, emitente } = origem;

  // ── Venda ──
  if (!venda.ativo) bloqueia('VENDA_INATIVA', 'Venda excluída não pode gerar NF-e.');
  if (!TIPO_VENDA_EMITIVEL.has(venda.tipo)) {
    bloqueia('VENDA_TIPO', `Venda do tipo ${venda.tipo} não gera NF-e (orçamento não é venda).`);
  }
  if (!STATUS_VENDA_EMITIVEL.has(venda.status)) {
    bloqueia('VENDA_STATUS', `Venda em ${venda.status} não gera NF-e; precisa estar APROVADA ou FATURADA.`);
  }

  // ── Emitente ──
  let snapEmitente: SnapshotNfe['emitente'] = null;
  if (!emitente || !emitente.ativo) {
    bloqueia('EMITENTE_AUSENTE', 'Não há configuração fiscal ativa do emitente.');
  } else {
    snapEmitente = {
      configuracaoId: emitente.id,
      ambiente: emitente.ambiente,
      cnpj: emitente.cnpj,
      razaoSocial: emitente.razaoSocial,
      inscricaoEstadual: emitente.inscricaoEstadual,
      crt: emitente.crt,
      uf: emitente.uf,
      codigoMunicipioIbge: emitente.codigoMunicipioIbge,
      serie: emitente.serieNfe,
      naturezaOperacao: texto(emitente.naturezaOperacaoPadrao),
    };
    // Produção é um ambiente válido aqui (Etapa 9): quem libera ou recusa são as
    // travas (NFE_PRODUCAO_AUTORIZADA) e a confirmação, no serviço e nas Edges.
    if (emitente.ambiente !== 'homologacao' && emitente.ambiente !== 'producao') {
      bloqueia('AMBIENTE_BLOQUEADO', 'Ambiente fiscal desconhecido na configuração.', { campo: 'emitente.ambiente' });
    }
    if (emitente.crt !== 1) {
      bloqueia('EMITENTE_CRT', `CRT ${emitente.crt} não é suportado: esta fase trata só CRT 1 (Simples Nacional, CSOSN).`, { campo: 'emitente.crt' });
    }
    const nat = snapEmitente.naturezaOperacao;
    if (nat.length < 1 || nat.length > 60) {
      bloqueia('NATUREZA_OPERACAO', 'Natureza da operação deve ter de 1 a 60 caracteres.', { campo: 'emitente.naturezaOperacao' });
    }
  }
  const ufEmitente = emitente?.uf ?? null;
  const homologacao = emitente?.ambiente === 'homologacao';

  // ── Destinatário ──
  let snapDest: SnapshotNfe['destinatario'] = null;
  let destino: SnapshotNfe['operacao']['destino'] = null;
  if (!venda.clienteId || !cliente) {
    bloqueia('DEST_AUSENTE', 'Venda sem cliente: NF-e modelo 55 exige destinatário.');
  } else {
    const bruto = texto(cliente.cpfCnpj);
    const doc = digitos(bruto);
    const tipoPessoa = cliente.tipoPessoa;
    if (!bruto) {
      bloqueia('DEST_DOC_AUSENTE', 'Cliente sem CPF/CNPJ.', { campo: 'destinatario.documento' });
    } else if (!soMascaraNumerica(bruto)) {
      bloqueia('DEST_DOC_ALFANUMERICO', 'CPF/CNPJ com letras: o contrato da Notaas aceita só CNPJ/CPF numérico.', { campo: 'destinatario.documento' });
    } else if (tipoPessoa === 'PJ') {
      if (doc.length !== 14) bloqueia('DEST_CNPJ_INVALIDO', 'Cliente PJ precisa de CNPJ com 14 dígitos.', { campo: 'destinatario.documento' });
      else if (!isValidCNPJ(doc)) bloqueia('DEST_CNPJ_INVALIDO', 'CNPJ do cliente inválido (dígito verificador).', { campo: 'destinatario.documento' });
    } else {
      if (doc.length !== 11) bloqueia('DEST_CPF_INVALIDO', 'Cliente PF precisa de CPF com 11 dígitos.', { campo: 'destinatario.documento' });
      else if (!isValidCPF(doc)) bloqueia('DEST_CPF_INVALIDO', 'CPF do cliente inválido (dígito verificador).', { campo: 'destinatario.documento' });
    }

    const nome = texto(cliente.nomeRazaoSocial);
    if (nome.length < 2) {
      bloqueia('DEST_NOME', 'Nome/razão social do cliente ausente.', { campo: 'destinatario.nome' });
    } else if (nome.length > 60) {
      // Em homologação o nome é trocado pelo literal da SEFAZ; em produção, bloquearia.
      if (homologacao) avisa('DEST_NOME_LONGO', 'Nome do cliente passa de 60 caracteres; em produção a nota seria bloqueada.', { campo: 'destinatario.nome' });
      else bloqueia('DEST_NOME', 'Nome/razão social do cliente passa de 60 caracteres.', { campo: 'destinatario.nome' });
    }

    // IE × contribuinte: deriva o indicador SEM corrigir o cadastro. Qualquer
    // combinação que não seja inequívoca bloqueia.
    const ieTexto = texto(cliente.rgIe).toUpperCase();
    const ieIsento = ieTexto === 'ISENTO';
    const ieDigitos = ieIsento ? '' : digitos(ieTexto);
    let indicadorIE: 1 | 2 | 9 | null = null;
    let ieDest: string | null = null;
    if (tipoPessoa === 'PF') {
      // Em PF o campo rg_ie guarda RG; não é IE.
      if (cliente.contribuinte === true) {
        bloqueia('DEST_IE_INCONSISTENTE', 'Cliente PF marcado como contribuinte de ICMS: situação não suportada nesta fase; revise o cadastro.', { campo: 'destinatario.contribuinte' });
      } else {
        indicadorIE = 9;
      }
    } else if (cliente.contribuinte === null || cliente.contribuinte === undefined) {
      bloqueia('DEST_IE_INDEFINIDO', 'Cadastro do cliente não informa se é contribuinte de ICMS.', { campo: 'destinatario.contribuinte' });
    } else if (cliente.contribuinte) {
      if (ieIsento) {
        indicadorIE = 2;
      } else if (!ieDigitos) {
        bloqueia('DEST_IE_INCONSISTENTE', 'Cliente marcado como contribuinte, mas sem Inscrição Estadual. Corrija a IE ou a marcação de contribuinte.', { campo: 'destinatario.ie' });
      } else if (!soMascaraNumerica(ieTexto) || ieDigitos.length < 2 || ieDigitos.length > 14) {
        bloqueia('DEST_IE_INVALIDA', 'Inscrição Estadual do cliente em formato inválido.', { campo: 'destinatario.ie' });
      } else {
        indicadorIE = 1;
        ieDest = ieDigitos;
      }
    } else if (ieDigitos || ieIsento) {
      bloqueia('DEST_IE_INCONSISTENTE', 'Cliente marcado como NÃO contribuinte, mas com Inscrição Estadual preenchida. Corrija o cadastro.', { campo: 'destinatario.ie' });
    } else {
      indicadorIE = 9;
    }
    if (indicadorIE === 1) {
      avisa('DEST_IE_DV_NAO_CONFERIDO', 'O dígito verificador da IE (regra de cada UF) não é conferido aqui; a SEFAZ confere.', { campo: 'destinatario.ie' });
    }

    const uf = texto(cliente.estado).toUpperCase();
    const ibge = texto(cliente.ibge);
    const cepBruto = texto(cliente.cep);
    const cep = digitos(cepBruto);
    const logradouro = texto(cliente.endereco);
    const bairro = texto(cliente.bairro);
    const cidade = texto(cliente.cidade);
    let numero = texto(cliente.numero);

    const faixa = (valor: string, campo: string, rotulo: string, min = 2, max = 60) => {
      if (!valor) bloqueia('DEST_ENDERECO', `Endereço do cliente sem ${rotulo}.`, { campo });
      else if (valor.length < min || valor.length > max) bloqueia('DEST_ENDERECO', `${rotulo} do cliente deve ter de ${min} a ${max} caracteres.`, { campo });
    };
    faixa(logradouro, 'destinatario.endereco.logradouro', 'logradouro');
    faixa(bairro, 'destinatario.endereco.bairro', 'bairro');
    faixa(cidade, 'destinatario.endereco.cidade', 'município');
    if (!numero) {
      numero = 'SN';
      avisa('DEST_NUMERO_SN', 'Endereço do cliente sem número; vai como "SN".', { campo: 'destinatario.endereco.numero' });
    } else if (numero.length > 60) {
      bloqueia('DEST_ENDERECO', 'Número do endereço passa de 60 caracteres.', { campo: 'destinatario.endereco.numero' });
    }

    if (!uf) {
      bloqueia('DEST_UF', 'Endereço do cliente sem UF.', { campo: 'destinatario.endereco.uf' });
    } else if (!UF_CODIGO_IBGE[uf]) {
      bloqueia('DEST_UF', `UF do cliente inválida: ${uf}.`, { campo: 'destinatario.endereco.uf' });
    }
    if (!ibge) {
      bloqueia('DEST_IBGE', 'Cliente sem código IBGE do município.', { campo: 'destinatario.endereco.codigoMunicipioIbge' });
    } else if (!/^\d{7}$/.test(ibge)) {
      bloqueia('DEST_IBGE', 'Código IBGE do município deve ter 7 dígitos.', { campo: 'destinatario.endereco.codigoMunicipioIbge' });
    } else if (uf && UF_CODIGO_IBGE[uf] && !ibge.startsWith(UF_CODIGO_IBGE[uf])) {
      bloqueia('DEST_IBGE', `Código IBGE ${ibge} não pertence à UF ${uf}.`, { campo: 'destinatario.endereco.codigoMunicipioIbge' });
    }
    if (cepBruto && (!soMascaraNumerica(cepBruto) || cep.length !== 8)) {
      bloqueia('DEST_CEP', 'CEP do cliente deve ter 8 dígitos.', { campo: 'destinatario.endereco.cep' });
    } else if (!cepBruto) {
      avisa('DEST_CEP_AUSENTE', 'Cliente sem CEP (opcional na NF-e).', { campo: 'destinatario.endereco.cep' });
    }

    let email = opcional(cliente.email);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      avisa('DEST_EMAIL_INVALIDO', 'E-mail do cliente inválido; não será enviado.', { campo: 'destinatario.email' });
      email = null;
    }

    if (uf && ufEmitente) {
      destino = uf === ufEmitente ? 'interna' : 'interestadual';
      if (destino === 'interestadual') {
        bloqueia('OPERACAO_INTERESTADUAL', `Emissão interestadual ainda não configurada (cliente em ${uf}, emitente em ${ufEmitente}).`, { campo: 'destinatario.endereco.uf' });
      }
    }

    snapDest = {
      clienteId: cliente.id,
      tipoPessoa,
      documento: doc,
      nome,
      inscricaoEstadual: ieDest ?? (ieIsento ? 'ISENTO' : null),
      contribuinte: cliente.contribuinte ?? null,
      indicadorIE,
      email,
      endereco: {
        logradouro,
        numero,
        complemento: opcional(cliente.complemento),
        bairro,
        cidade,
        uf,
        codigoMunicipioIbge: ibge,
        cep: cep || null,
      },
    };
    if (snapDest.endereco.complemento && snapDest.endereco.complemento.length > 60) {
      bloqueia('DEST_ENDERECO', 'Complemento do endereço passa de 60 caracteres.', { campo: 'destinatario.endereco.complemento' });
    }
  }

  // ── Operação ──
  const finalidadeCompra = venda.finalidadeCompra ?? null;
  const consumidorFinal = consumidorFinalDaFinalidade(finalidadeCompra);
  const presenca = regras.presencaComprador ?? null;
  const intermediador = regras.indicadorIntermediador ?? null;
  if (consumidorFinal === null) {
    bloqueia('CONSUMIDOR_FINAL_INDEFINIDO', 'Finalidade da compra não informada na venda (uso próprio ou revenda); ela define o consumidor final da NF-e.', { campo: 'venda.finalidadeCompra' });
  } else if (consumidorFinal === 0 && snapDest?.indicadorIE === 9) {
    // SEFAZ, rejeição 696.
    bloqueia('CONSUMIDOR_FINAL_INCOERENTE', 'Venda para revenda com destinatário não contribuinte: a SEFAZ exige consumidor final (rejeição 696). Revise a finalidade da compra ou o cadastro do cliente.', { campo: 'venda.finalidadeCompra' });
  }
  if (presenca === null) {
    bloqueia('PRESENCA_INDEFINIDA', 'Presença do comprador (indPres) não está definida para a operação; é decisão pendente.', { campo: 'operacao.presencaComprador' });
  } else if (!PRESENCA_VALIDAS.has(presenca)) {
    bloqueia('PRESENCA_INDEFINIDA', `Presença do comprador inválida: ${presenca}.`, { campo: 'operacao.presencaComprador' });
  } else if (PRESENCA_EXIGE_INTERMEDIADOR.has(presenca) && intermediador === null) {
    bloqueia('INTERMEDIADOR_INDEFINIDO', 'Operação não presencial exige indicador de intermediador (rejeição 434 da SEFAZ).', { campo: 'operacao.indicadorIntermediador' });
  }

  // ── Itens ──
  const itensOrdenados = [...origem.itens].sort(
    (a, b) => a.item.ordem - b.item.ordem || a.item.id.localeCompare(b.item.id),
  );
  if (itensOrdenados.length === 0) bloqueia('ITENS_AUSENTES', 'Venda sem itens.');
  if (itensOrdenados.length > MAX_ITENS_NFE) bloqueia('ITENS_EXCESSO', `NF-e aceita no máximo ${MAX_ITENS_NFE} itens.`);

  interface ItemCalculado {
    snap: SnapshotNfe['itens'][number];
    bruto: number | null;
    descItem: number | null;
    liquido: number | null;
  }
  const calculados: ItemCalculado[] = itensOrdenados.map(({ item, produto }, idx) => {
    const posicao = idx + 1;
    const b = (codigo: string, mensagem: string, campo: string) => bloqueia(codigo, mensagem, { campo: `itens[${posicao}].${campo}`, item: posicao });
    const a = (codigo: string, mensagem: string, campo: string) => avisa(codigo, mensagem, { campo: `itens[${posicao}].${campo}`, item: posicao });

    if (!produto) b('ITEM_PRODUTO_AUSENTE', `Item ${posicao}: produto não encontrado.`, 'produtoId');

    const codigo = produto?.codigo != null ? String(produto.codigo) : null;
    if (!codigo) b('ITEM_CODIGO', `Item ${posicao}: produto sem código.`, 'codigo');

    const descricao = texto(item.produtoDescricao);
    if (!descricao) b('ITEM_DESCRICAO', `Item ${posicao}: sem descrição.`, 'descricao');
    else if (descricao.length > 120) b('ITEM_DESCRICAO', `Item ${posicao}: descrição passa de 120 caracteres.`, 'descricao');

    const unidade = texto(item.produtoUnidade).toUpperCase();
    if (!unidade || unidade.length > 6) b('ITEM_UNIDADE', `Item ${posicao}: unidade deve ter de 1 a 6 caracteres.`, 'unidade');

    // Quantidade e valores
    const qtd = milesimos(item.quantidade);
    const unit = centavos(item.precoUnitario);
    const descItem = centavos(item.descontoItemValor ?? '0');
    const totalGravado = centavos(item.valorTotalItem);
    if (qtd === null || qtd <= 0) b('ITEM_QUANTIDADE', `Item ${posicao}: quantidade deve ser maior que zero.`, 'quantidade');
    if (unit === null || unit <= 0) b('ITEM_VALOR_UNITARIO', `Item ${posicao}: valor unitário deve ser maior que zero.`, 'valorUnitario');
    let bruto: number | null = null;
    let liquido: number | null = null;
    if (qtd !== null && qtd > 0 && unit !== null && unit > 0) {
      bruto = valorBrutoCentavos(qtd, unit);
      if (descItem === null || descItem < 0) {
        b('ITEM_DESCONTO', `Item ${posicao}: desconto inválido.`, 'desconto');
      } else if (descItem > bruto) {
        b('ITEM_DESCONTO', `Item ${posicao}: desconto maior que o valor do item.`, 'desconto');
      } else {
        liquido = bruto - descItem;
        if (totalGravado !== liquido) {
          b('ITEM_TOTAL_DIVERGENTE', `Item ${posicao}: total gravado (${item.valorTotalItem}) difere de quantidade × unitário − desconto (${textoCentavos(liquido)}). Salve a venda de novo.`, 'valorTotal');
        }
      }
    }

    // Classificação fiscal — tudo do cadastro do produto, nada deduzido.
    const ncmBruto = texto(produto?.ncm);
    const ncm = digitos(ncmBruto);
    if (!ncmBruto) b('ITEM_NCM_AUSENTE', `Item ${posicao}: produto sem NCM.`, 'ncm');
    else if (!soMascaraNumerica(ncmBruto) || ncm.length !== 8) b('ITEM_NCM_INVALIDO', `Item ${posicao}: NCM deve ter exatamente 8 dígitos.`, 'ncm');
    else if (ncm === '00000000') b('ITEM_NCM_INVALIDO', `Item ${posicao}: NCM 00000000 não serve para mercadoria.`, 'ncm');

    const cfopBruto = texto(produto?.cfop);
    const cfop = digitos(cfopBruto);
    if (!cfopBruto) b('ITEM_CFOP_AUSENTE', `Item ${posicao}: produto sem CFOP.`, 'cfop');
    else if (!soMascaraNumerica(cfopBruto) || cfop.length !== 4) b('ITEM_CFOP_INVALIDO', `Item ${posicao}: CFOP deve ter exatamente 4 dígitos.`, 'cfop');
    else if (destino === 'interna' && !cfop.startsWith('5')) {
      b('ITEM_CFOP_INCOERENTE', `Item ${posicao}: CFOP ${cfop} não é de saída interna (esperado 5xxx para cliente na mesma UF).`, 'cfop');
    } else if (destino === null && !cfop.startsWith('5') && !cfop.startsWith('6')) {
      b('ITEM_CFOP_INCOERENTE', `Item ${posicao}: CFOP ${cfop} não é de saída.`, 'cfop');
    }

    const csosn = texto(produto?.csosn);
    if (!csosn) b('ITEM_CSOSN_AUSENTE', `Item ${posicao}: produto sem CSOSN (obrigatório para CRT 1).`, 'csosn');
    else if (/^\d{2}$/.test(csosn)) b('ITEM_CSOSN_INVALIDO', `Item ${posicao}: "${csosn}" é CST de ICMS; emitente CRT 1 exige CSOSN.`, 'csosn');
    else if (!CSOSN_VALIDOS.has(csosn)) b('ITEM_CSOSN_INVALIDO', `Item ${posicao}: CSOSN ${csosn} inválido.`, 'csosn');
    else if (CSOSN_EXIGE_DADOS_AUSENTES.has(csosn)) {
      b('ITEM_CSOSN_NAO_SUPORTADO', `Item ${posicao}: CSOSN ${csosn} exige dados (crédito do Simples ou ICMS-ST) que o cadastro não tem.`, 'csosn');
    } else if (csosn === '500') {
      a('ITEM_CSOSN_500', `Item ${posicao}: CSOSN 500 vai sem os valores de ICMS-ST retido; confirmar com o contador se a UF exige.`, 'csosn');
    }

    const cst = texto(produto?.cstPisCofins);
    if (!cst) b('ITEM_CST_PIS_COFINS_AUSENTE', `Item ${posicao}: produto sem CST de PIS/COFINS.`, 'cstPisCofins');
    else if (!CST_PIS_COFINS_SAIDA.has(cst)) b('ITEM_CST_PIS_COFINS_INVALIDO', `Item ${posicao}: CST PIS/COFINS ${cst} não é de saída.`, 'cstPisCofins');
    else if (CST_PIS_COFINS_EXIGE_ALIQUOTA.has(cst)) {
      b('ITEM_CST_PIS_COFINS_SEM_ALIQUOTA', `Item ${posicao}: CST PIS/COFINS ${cst} exige alíquota, que o cadastro não tem.`, 'cstPisCofins');
    }

    const cestBruto = texto(produto?.cest);
    const cest = digitos(cestBruto);
    if (cestBruto && (!soMascaraNumerica(cestBruto) || cest.length !== 7)) {
      b('ITEM_CEST_INVALIDO', `Item ${posicao}: CEST deve ter 7 dígitos.`, 'cest');
    }

    const eanBruto = texto(produto?.codigoEan).toUpperCase();
    const ean = eanBruto === 'SEM GTIN' ? '' : digitos(eanBruto);
    if (eanBruto && eanBruto !== 'SEM GTIN' && (!soMascaraNumerica(eanBruto) || !gtinValido(ean))) {
      b('ITEM_EAN_INVALIDO', `Item ${posicao}: EAN/GTIN inválido.`, 'ean');
    }

    const origemMerc = texto(produto?.origem) || null;
    if (origemMerc !== '0') {
      b('ITEM_ORIGEM_NAO_SUPORTADA', `Item ${posicao}: origem da mercadoria ${origemMerc ?? '(vazia)'} não pode ser enviada — o contrato da Notaas não tem esse campo.`, 'origem');
    }

    return {
      bruto,
      descItem,
      liquido,
      snap: {
        posicao,
        vendaItemId: item.id,
        produtoId: item.produtoId,
        codigo,
        descricao,
        unidade,
        quantidade: qtd !== null ? textoMilesimos(qtd) : null,
        valorUnitario: unit !== null ? textoCentavos(unit) : null,
        valorBruto: bruto !== null ? textoCentavos(bruto) : null,
        descontoItem: descItem !== null ? textoCentavos(descItem) : null,
        descontoRateado: null,
        outrasDespesas: null,
        ean: ean || null,
        fiscal: {
          ncm: ncm || null,
          cfop: cfop || null,
          csosn: csosn || null,
          cstPis: cst || null,
          cstCofins: cst || null,
          cest: cest || null,
          origem: origemMerc,
        },
      },
    };
  });
  if (calculados.length > 0) {
    avisa('ORIGEM_MERCADORIA_NAO_ENVIADA', 'A origem da mercadoria (0 = nacional) não vai no payload: o contrato da Notaas não tem o campo. Confirmar com a Notaas que o padrão é 0.');
    avisa('CST_PIS_COFINS_CAMPO_UNICO', 'CST de PIS e de COFINS vêm do mesmo campo do produto (cst_pis_cofins).');
  }

  // ── Totais, rateio e frete ──
  const descGeral = centavos(venda.descontoValor ?? '0');
  const acrescimo = centavos(venda.acrescimo ?? '0');
  const frete = centavos(venda.valorFrete ?? '0');
  const totalVenda = centavos(venda.valorTotal);
  const subtotalVenda = centavos(venda.subtotal);
  const itensOk = calculados.length > 0 && calculados.every((c) => c.liquido !== null);

  if (descGeral === null || descGeral < 0) bloqueia('TOTAL_DESCONTO', 'Desconto geral da venda inválido.', { campo: 'totais.descontoGeral' });
  if (acrescimo === null || acrescimo < 0) bloqueia('TOTAL_ACRESCIMO', 'Acréscimo da venda inválido.', { campo: 'totais.acrescimo' });
  if (frete === null || frete < 0) {
    bloqueia('TOTAL_FRETE', 'Frete da venda inválido.', { campo: 'totais.frete' });
  } else if (frete > 0) {
    bloqueia('FRETE_SEM_MODALIDADE', 'Venda com frete exige modalidade de frete, que o sistema ainda não registra.', { campo: 'totais.frete' });
  } else {
    avisa('FRETE_MODALIDADE_OMITIDA', 'Sem frete: modalidade não é enviada e a Notaas usa 9 (sem ocorrência de transporte).', { campo: 'totais.frete' });
  }
  if (totalVenda === null) bloqueia('TOTAL_VENDA', 'Valor total da venda inválido.', { campo: 'totais.total' });

  let somaBruto: number | null = null;
  let somaDescItens: number | null = null;
  if (itensOk) {
    const liquidos = calculados.map((c) => c.liquido!);
    somaBruto = calculados.reduce((s, c) => s + c.bruto!, 0);
    somaDescItens = calculados.reduce((s, c) => s + c.descItem!, 0);
    const somaLiquidos = liquidos.reduce((s, v) => s + v, 0);

    if (subtotalVenda !== somaLiquidos) {
      bloqueia('TOTAL_SUBTOTAL_DIVERGENTE', `Subtotal da venda (${venda.subtotal}) difere da soma dos itens (${textoCentavos(somaLiquidos)}).`, { campo: 'totais.produtos' });
    }

    if (descGeral !== null && descGeral >= 0) {
      if (descGeral > somaLiquidos) {
        bloqueia('TOTAL_DESCONTO', 'Desconto geral maior que a soma dos itens.', { campo: 'totais.descontoGeral' });
      } else {
        const partes = ratear(descGeral, liquidos);
        if (!partes) {
          bloqueia('RATEIO_DESCONTO', 'Não foi possível ratear o desconto geral (itens sem valor).', { campo: 'totais.descontoGeral' });
        } else {
          partes.forEach((p, i) => {
            calculados[i].snap.descontoRateado = textoCentavos(p);
            // A sobra de centavos vai para o último item; num item muito
            // pequeno ela poderia passar do valor dele (SEFAZ: vDesc ≤ vProd).
            if (p > liquidos[i]) {
              bloqueia('RATEIO_DESCONTO', `Item ${i + 1}: rateio do desconto geral passa do valor do item.`, { campo: `itens[${i + 1}].desconto`, item: i + 1 });
            }
          });
        }
      }
    }
    if (acrescimo !== null && acrescimo >= 0) {
      const partes = ratear(acrescimo, liquidos);
      if (!partes) bloqueia('RATEIO_ACRESCIMO', 'Não foi possível ratear o acréscimo (itens sem valor).', { campo: 'totais.acrescimo' });
      else partes.forEach((p, i) => (calculados[i].snap.outrasDespesas = textoCentavos(p)));
    }

    if (descGeral !== null && acrescimo !== null && frete !== null && totalVenda !== null) {
      const calculado = somaBruto - somaDescItens - descGeral + acrescimo + frete;
      if (calculado !== totalVenda) {
        bloqueia('TOTAL_DIVERGENTE', `Total da venda (${venda.valorTotal}) difere de itens − descontos + acréscimos + frete (${textoCentavos(calculado)}).`, { campo: 'totais.total' });
      }
    }
  }

  // ── Pagamento ──
  let snapPag: SnapshotNfe['pagamento'] = null;
  if (!venda.formaPagamentoId || !formaPagamento) {
    bloqueia('PAGAMENTO_AUSENTE', 'Venda sem forma de pagamento.', { campo: 'pagamento' });
  } else {
    const r = tPagDaForma(formaPagamento.tipo, regras.tipoPix);
    if (!r.ok) {
      if (r.motivo === 'pix_indefinido') {
        bloqueia('PAGAMENTO_PIX_INDEFINIDO', 'Tipo de PIX precisa ser definido para emissão da NF-e.', { campo: 'pagamento.tPag' });
      } else {
        bloqueia('PAGAMENTO_DESCONHECIDO', `Forma de pagamento "${formaPagamento.nome}" (tipo ${formaPagamento.tipo ?? 'vazio'}) sem correspondência confirmada na tabela de meios de pagamento da NF-e.`, { campo: 'pagamento.tPag' });
      }
    } else if (r.tPag === '03' || r.tPag === '04') {
      avisa('PAGAMENTO_CARTAO_SEM_GRUPO', 'Pagamento com cartão vai sem o grupo de cartão (integração, credenciadora, bandeira): o sistema não guarda esses dados.', { campo: 'pagamento' });
    } else if (r.tPag === '15') {
      avisa('PAGAMENTO_BOLETO', 'Boleto vai como 15 (Boleto Bancário). Confirmar com o contador se venda a prazo deve usar 91 (pagamento posterior).', { campo: 'pagamento' });
    }
    snapPag = {
      formaPagamentoId: formaPagamento.id,
      nome: texto(formaPagamento.nome),
      tipoCadastro: formaPagamento.tipo ?? null,
      tPag: r.ok ? r.tPag : null,
      valor: totalVenda !== null ? textoCentavos(totalVenda) : null,
    };
  }

  const snapshot: SnapshotNfe = {
    versao: 1,
    origem: { tipo: 'venda', id: venda.id, numero: venda.numero ?? null, tipoVenda: venda.tipo, status: venda.status },
    emitente: snapEmitente,
    destinatario: snapDest,
    itens: calculados.map((c) => c.snap),
    pagamento: snapPag,
    totais: {
      produtos: somaBruto !== null ? textoCentavos(somaBruto) : null,
      descontoItens: somaDescItens !== null ? textoCentavos(somaDescItens) : null,
      descontoGeral: descGeral !== null ? textoCentavos(descGeral) : null,
      acrescimo: acrescimo !== null ? textoCentavos(acrescimo) : null,
      frete: frete !== null ? textoCentavos(frete) : null,
      total: totalVenda !== null ? textoCentavos(totalVenda) : null,
    },
    operacao: {
      destino,
      finalidadeCompra,
      consumidorFinal,
      presencaComprador: presenca,
      indicadorIntermediador: intermediador,
    },
  };

  if (bloqueios.length > 0) {
    return { snapshot, payload: null, payloadHash: null, bloqueios, avisos };
  }

  const payload = montarPayload(snapshot);
  return { snapshot, payload, payloadHash: hashPayload(payload), bloqueios, avisos };
}

/**
 * Payload a partir do snapshot já validado (sem bloqueios). Toda informação
 * sai do snapshot, então snapshot gravado + esta função reconstroem o payload.
 */
export function montarPayload(s: SnapshotNfe): PayloadNotaasNfe {
  const d = s.destinatario!;
  const e = s.emitente!;
  const homologacao = e.ambiente === 'homologacao';
  const cent = (t: string | null) => centavos(t ?? '0')!;

  const payload: PayloadNotaasNfe = {
    modelo: 55,
    naturezaOperacao: e.naturezaOperacao,
    tipoOperacao: 1,
    finalidade: 1,
    destinoOperacao: 1,
    consumidorFinal: s.operacao.consumidorFinal!,
    presencaComprador: s.operacao.presencaComprador!,
    ...(s.operacao.indicadorIntermediador !== null ? { indicadorIntermediador: s.operacao.indicadorIntermediador } : {}),
    dest: {
      ...(d.documento.length === 14 ? { cnpj: d.documento } : { cpf: d.documento }),
      nome: homologacao ? NOME_DESTINATARIO_HOMOLOGACAO : d.nome,
      ...(d.indicadorIE === 1 && d.inscricaoEstadual ? { ie: d.inscricaoEstadual } : {}),
      indicadorIE: d.indicadorIE!,
      ...(d.email ? { email: d.email } : {}),
      endereco: {
        logradouro: d.endereco.logradouro,
        numero: d.endereco.numero,
        ...(d.endereco.complemento ? { complemento: d.endereco.complemento } : {}),
        bairro: d.endereco.bairro,
        codigoMunicipio: Number(d.endereco.codigoMunicipioIbge),
        cidade: d.endereco.cidade,
        uf: d.endereco.uf,
        ...(d.endereco.cep ? { cep: d.endereco.cep } : {}),
      },
    },
    items: s.itens.map((i) => {
      const desconto = cent(i.descontoItem) + cent(i.descontoRateado);
      const outras = cent(i.outrasDespesas);
      return {
        codigo: i.codigo!,
        descricao: i.descricao,
        ncm: i.fiscal.ncm!,
        cfop: i.fiscal.cfop!,
        unidade: i.unidade,
        quantidade: unidades(milesimos(i.quantidade)!),
        valorUnitario: reais(cent(i.valorUnitario)),
        valorTotal: reais(cent(i.valorBruto)),
        ...(i.ean ? { ean: i.ean } : {}),
        csosn: i.fiscal.csosn!,
        cstPis: i.fiscal.cstPis!,
        cstCofins: i.fiscal.cstCofins!,
        ...(i.fiscal.cest ? { cest: i.fiscal.cest } : {}),
        ...(desconto > 0 ? { desconto: reais(desconto) } : {}),
        ...(outras > 0 ? { outrasDespesas: reais(outras) } : {}),
      };
    }),
    pagamentos: [{ tipoPagamento: s.pagamento!.tPag!, valor: reais(cent(s.pagamento!.valor)) }],
    ...(s.origem.numero !== null ? { infCpl: `VENDA Nº ${s.origem.numero}` } : {}),
  };
  return payload;
}
