// Modelo do DANFE (6E.4): XML autorizado (nfeProc) → todos os campos do DANFE,
// já formatados para impressão e divididos em folhas.
//
// Puro (sem Deno, sem banco, sem rede): roda igual na Edge e no Vitest. O PDF
// (etapa seguinte) só desenha o que sai daqui.
//
// Regras:
//   - NADA É INVENTADO: todo valor vem do XML. Campo ausente no XML fica ''
//     (lista vazia para grupos repetidos). Situações que não estão no XML
//     (NF-e cancelada) vêm do chamador, que as lê do documento gravado.
//   - Formatação só muda a apresentação, nunca o valor: decimais são
//     convertidos como TEXTO (sem float, sem arredondar), datas e horas são as
//     do próprio XML (sem conversão de fuso).
//   - Como no DANFE de referência: valores sem separador de milhar ("2536,00")
//     e zeros dos campos de imposto em branco (só o valor total dos produtos e
//     o da nota aparecem sempre).
//   - Só NF-e modelo 55 autorizada (cStat 100/150) com protocolo da MESMA
//     chave; qualquer outra coisa é recusada, nunca "ajustada".

import { leXml, filho, filhos, texto, XmlInvalido, type NoXml } from './xml-leitor.ts';
import { LIMITE_XML_BYTES } from './nfe-xml.ts';

// ── Tipos ────────────────────────────────────────────────────────────────────

export interface EnderecoDanfe {
  logradouro: string;
  numero: string;
  complemento: string;
  bairro: string;
  municipio: string;
  uf: string;
  cep: string;
  fone: string;
}

export interface EmitenteDanfe {
  nome: string;
  fantasia: string;
  /** CNPJ ou CPF formatado. */
  documento: string;
  inscricaoEstadual: string;
  /** IE do substituto tributário (IEST). */
  inscricaoEstadualSt: string;
  inscricaoMunicipal: string;
  endereco: EnderecoDanfe;
}

export interface DestinatarioDanfe {
  nome: string;
  /** CNPJ ou CPF formatado (ou o idEstrangeiro como veio). */
  documento: string;
  inscricaoEstadual: string;
  email: string;
  endereco: EnderecoDanfe;
}

export interface IdentificacaoDanfe {
  /** nNF com 9 dígitos agrupados: 000.000.109 */
  numero: string;
  serie: string;
  modelo: string;
  /** tpNF: '0' entrada, '1' saída. */
  tipoOperacao: string;
  naturezaOperacao: string;
  chave: string;
  /** Chave em 11 blocos de 4 dígitos. */
  chaveFormatada: string;
  /** Conteúdo do código de barras (CODE-128C): a chave, só dígitos. */
  codigoBarras: string;
  protocolo: string;
  dataProtocolo: string;
  horaProtocolo: string;
  dataEmissao: string;
  horaEmissao: string;
  dataSaidaEntrada: string;
  horaSaidaEntrada: string;
  /** tpAmb: '1' produção, '2' homologação. */
  ambiente: string;
  /** tpEmis: '1' normal; outro = contingência. */
  tipoEmissao: string;
  dataContingencia: string;
  horaContingencia: string;
  justificativaContingencia: string;
}

export interface FaturaDanfe {
  numero: string;
  valorOriginal: string;
  valorDesconto: string;
  valorLiquido: string;
}

export interface DuplicataDanfe {
  numero: string;
  vencimento: string;
  valor: string;
}

export interface PagamentoDanfe {
  /** tPag como veio. */
  codigo: string;
  /** Descrição do tPag (xPag, quando o XML traz). */
  forma: string;
  /** indPag: '0' à vista, '1' a prazo ('' se ausente). */
  indicador: string;
  valor: string;
}

export interface ImpostosDanfe {
  baseIcms: string;
  valorIcms: string;
  valorIcmsDesonerado: string;
  valorFcp: string;
  baseIcmsSt: string;
  valorIcmsSt: string;
  valorFcpSt: string;
  valorProdutos: string;
  valorFrete: string;
  valorSeguro: string;
  valorDesconto: string;
  outrasDespesas: string;
  valorII: string;
  valorIpi: string;
  valorIpiDevolvido: string;
  valorPis: string;
  valorCofins: string;
  valorTotalNota: string;
  valorAproximadoTributos: string;
}

export interface IssqnDanfe {
  inscricaoMunicipal: string;
  valorServicos: string;
  baseIssqn: string;
  valorIssqn: string;
}

export interface VolumeDanfe {
  quantidade: string;
  especie: string;
  marca: string;
  numeracao: string;
  pesoBruto: string;
  pesoLiquido: string;
}

export interface TransporteDanfe {
  /** modFrete como veio. */
  modalidade: string;
  modalidadeDescricao: string;
  nome: string;
  documento: string;
  inscricaoEstadual: string;
  endereco: string;
  municipio: string;
  uf: string;
  placa: string;
  placaUf: string;
  codigoAntt: string;
  volumes: VolumeDanfe[];
}

export interface ItemDanfe {
  nItem: string;
  codigo: string;
  descricao: string;
  /** infAdProd (impresso abaixo da descrição). */
  informacaoAdicional: string;
  /** Descrição + informação adicional, quebradas na largura da coluna. */
  descricaoLinhas: string[];
  /** Código quebrado na largura da coluna (o item ocupa o maior dos dois). */
  codigoLinhas: string[];
  ncm: string;
  /** Origem + CST (ou CSOSN): "0102", "000". */
  cst: string;
  cfop: string;
  unidade: string;
  quantidade: string;
  valorUnitario: string;
  valorTotal: string;
  valorDesconto: string;
  baseIcms: string;
  valorIcms: string;
  valorIpi: string;
  aliquotaIcms: string;
  aliquotaIpi: string;
}

export interface AdicionaisDanfe {
  /** infCpl + obsCont, como vieram. */
  complementares: string;
  /** infAdFisco + obsFisco (área "Reservado ao fisco"). */
  fisco: string;
}

export interface SituacaoDanfe {
  homologacao: boolean;
  cancelada: boolean;
  contingencia: boolean;
  /** Textos de marca d'água, na ordem de destaque. */
  marcas: string[];
}

export interface CanhotoDanfe {
  emitente: string;
  destinatario: string;
  numero: string;
  serie: string;
  dataEmissao: string;
  valorTotal: string;
}

export interface FolhaDanfe {
  numero: number;
  total: number;
  /** "Folha 1 / 3" */
  rotulo: string;
  itens: ItemDanfe[];
  /** Linhas da área de itens ocupadas nesta folha. */
  linhasItens: number;
  /** Folha 1: o quadro de dados adicionais. Demais: a continuação (se houver). */
  adicionais: string[];
  /** Folha 1: o quadro "reservado ao fisco". Demais: sempre vazio. */
  fisco: string[];
}

export interface Danfe {
  canhoto: CanhotoDanfe;
  emitente: EmitenteDanfe;
  identificacao: IdentificacaoDanfe;
  destinatario: DestinatarioDanfe;
  fatura: FaturaDanfe | null;
  duplicatas: DuplicataDanfe[];
  pagamentos: PagamentoDanfe[];
  impostos: ImpostosDanfe;
  issqn: IssqnDanfe | null;
  transporte: TransporteDanfe;
  itens: ItemDanfe[];
  adicionais: AdicionaisDanfe;
  situacao: SituacaoDanfe;
  folhas: FolhaDanfe[];
}

/**
 * Capacidade de cada folha, em linhas da tabela de itens e em caracteres por
 * linha. Estimativa para A4 retrato como o DANFE de referência; o PDF calibra
 * com as medidas reais da fonte.
 */
export interface LayoutDanfe {
  /** Linhas de item na folha 1 (que tem todos os quadros). */
  linhasItensPrimeira: number;
  /** Linhas de item nas folhas seguintes (só cabeçalho + itens). */
  linhasItensDemais: number;
  /** Caracteres por linha na coluna de descrição. */
  caracteresDescricao: number;
  /** Linhas do quadro "Informações complementares" da folha 1. */
  linhasAdicionaisPrimeira: number;
  caracteresAdicionais: number;
  caracteresFisco: number;
  /** Linhas que o título "Dados adicionais (continuação)" ocupa. */
  linhasTituloContinuacao: number;
  /**
   * Medida real (o PDF passa a da fonte): quebra o texto na largura da coluna.
   * Sem ela, a quebra é por número de caracteres (caracteres*).
   */
  quebraDescricao?: (texto: string) => string[];
  quebraCodigo?: (texto: string) => string[];
  quebraAdicionais?: (texto: string) => string[];
  quebraFisco?: (texto: string) => string[];
}

export const LAYOUT_PADRAO: LayoutDanfe = {
  linhasItensPrimeira: 30,
  linhasItensDemais: 62,
  caracteresDescricao: 60,
  linhasAdicionaisPrimeira: 12,
  caracteresAdicionais: 95,
  caracteresFisco: 45,
  linhasTituloContinuacao: 2,
};

export interface OpcoesDanfe {
  /** Do documento gravado (status 'cancelled'): o nfeProc não diz isso. */
  cancelada?: boolean;
  layout?: Partial<LayoutDanfe>;
}

export type ResultadoDanfe = { tipo: 'ok'; danfe: Danfe } | { tipo: 'invalido'; motivo: string };

// ── Textos fixos (tabelas do leiaute 4.00) ──────────────────────────────────

export const MARCA_HOMOLOGACAO = 'SEM VALOR FISCAL — NF-e emitida em ambiente de homologação';
export const MARCA_CANCELADA = 'NF-e CANCELADA';
export const MARCA_CONTINGENCIA = 'DANFE em contingência';

const MODALIDADE_FRETE: Record<string, string> = {
  '0': 'Por conta do Remetente (CIF)',
  '1': 'Por conta do Destinatário (FOB)',
  '2': 'Por conta de Terceiros',
  '3': 'Transporte Próprio por conta do Remetente',
  '4': 'Transporte Próprio por conta do Destinatário',
  '9': 'Sem Ocorrência de Transporte',
};

const FORMA_PAGAMENTO: Record<string, string> = {
  '01': 'Dinheiro',
  '02': 'Cheque',
  '03': 'Cartão de Crédito',
  '04': 'Cartão de Débito',
  '05': 'Cartão da Loja (Private Label), Crediário Digital',
  '10': 'Vale Alimentação',
  '11': 'Vale Refeição',
  '12': 'Vale Presente',
  '13': 'Vale Combustível',
  '15': 'Boleto Bancário',
  '16': 'Depósito Bancário',
  '17': 'Pagamento Instantâneo (PIX) — Dinâmico',
  '18': 'Transferência bancária, Carteira Digital',
  '19': 'Programa de fidelidade, Cashback, Crédito Virtual',
  '20': 'Pagamento Instantâneo (PIX) — Estático',
  '21': 'Crédito em Loja',
  '22': 'Pagamento Eletrônico não Informado',
  '90': 'Sem pagamento',
  '99': 'Outros',
};

const CSTAT_AUTORIZADA = new Set(['100', '150']);

// ── Formatação (só apresentação) ────────────────────────────────────────────

const t = (no: NoXml | null | undefined, ...caminho: string[]) => texto(no, ...caminho) ?? '';
const soDigitos = (v: string) => v.replace(/\D/g, '');

/** CNPJ (14) ou CPF (11) com máscara; outro conteúdo, como veio. */
export function formataDocumento(v: string): string {
  const d = soDigitos(v);
  if (d.length === 14 && d === v) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
  if (d.length === 11 && d === v) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
  return v;
}

export function formataCep(v: string): string {
  return /^\d{8}$/.test(v) ? `${v.slice(0, 5)}-${v.slice(5)}` : v;
}

export function formataFone(v: string): string {
  if (/^\d{10}$/.test(v)) return `(${v.slice(0, 2)}) ${v.slice(2, 6)}-${v.slice(6)}`;
  if (/^\d{11}$/.test(v)) return `(${v.slice(0, 2)}) ${v.slice(2, 7)}-${v.slice(7)}`;
  return v;
}

/** IE de MG (13 dígitos) na máscara da SEF-MG; demais UFs, como veio. */
export function formataIe(v: string, uf: string): string {
  if (uf === 'MG' && /^\d{13}$/.test(v)) return `${v.slice(0, 3)}.${v.slice(3, 9)}-${v.slice(9)}`;
  return v;
}

/**
 * Decimal do XML ("2536.00") → "2536,00", tratado como texto: nunca arredonda.
 * Zeros à direita além de `minimo` casas saem; texto que não é decimal volta
 * como veio.
 */
export function formataDecimal(v: string, minimo: number): string {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(v);
  if (!m) return v;
  let dec = m[3] ?? '';
  while (dec.length > minimo && dec.endsWith('0')) dec = dec.slice(0, -1);
  dec = dec.padEnd(minimo, '0');
  const inteiro = m[2].replace(/^0+(?=\d)/, '');
  return `${m[1]}${inteiro}${dec ? `,${dec}` : ''}`;
}

const ehZero = (v: string) => /^-?0*(\.0*)?$/.test(v) && /\d/.test(v);
const moeda = (v: string) => (v ? formataDecimal(v, 2) : '');
/** Imposto: zero fica em branco (como no DANFE de referência). */
const imposto = (v: string) => (v && !ehZero(v) ? formataDecimal(v, 2) : '');

/** "2026-10-21T13:05:20-03:00" → "21/10/2026" (data do próprio XML). */
export function formataData(v: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

/** "2026-10-21T13:05:20-03:00" → "13:05:20" (hora do próprio XML, sem fuso). */
export function formataHora(v: string): string {
  const m = /T(\d{2}:\d{2}:\d{2})/.exec(v);
  return m ? m[1] : '';
}

export function formataNumeroNota(v: string): string {
  if (!/^\d{1,9}$/.test(v)) return v;
  const d = v.padStart(9, '0');
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6)}`;
}

export function formataChave(chave: string): string {
  return (chave.match(/\d{1,4}/g) ?? []).join(' ');
}

/** Quebra o texto em linhas de até `largura` caracteres, nos espaços. */
export function quebraTexto(valor: string, largura: number): string[] {
  const linhas: string[] = [];
  for (const paragrafo of valor.split(/\r?\n/)) {
    let atual = '';
    for (const palavra of paragrafo.split(/\s+/).filter(Boolean)) {
      let p = palavra;
      while (p.length > largura) {
        if (atual) { linhas.push(atual); atual = ''; }
        linhas.push(p.slice(0, largura));
        p = p.slice(largura);
      }
      if (!p) continue;
      if (!atual) atual = p;
      else if (atual.length + 1 + p.length <= largura) atual += ` ${p}`;
      else { linhas.push(atual); atual = p; }
    }
    if (atual) linhas.push(atual);
  }
  return linhas;
}

// ── Leitura dos blocos ──────────────────────────────────────────────────────

function endereco(no: NoXml | null): EnderecoDanfe {
  const uf = t(no, 'UF');
  return {
    logradouro: t(no, 'xLgr'),
    numero: t(no, 'nro'),
    complemento: t(no, 'xCpl'),
    bairro: t(no, 'xBairro'),
    municipio: t(no, 'xMun'),
    uf,
    cep: formataCep(t(no, 'CEP')),
    fone: formataFone(t(no, 'fone')),
  };
}

function documentoDe(no: NoXml | null): string {
  const cnpj = t(no, 'CNPJ');
  if (cnpj) return formataDocumento(cnpj);
  const cpf = t(no, 'CPF');
  if (cpf) return formataDocumento(cpf);
  return t(no, 'idEstrangeiro');
}

function item(det: NoXml, layout: LayoutDanfe): ItemDanfe {
  const prod = filho(det, 'prod');
  const imp = filho(det, 'imposto');
  // ICMS: um único grupo filho (ICMS00…ICMS90, ICMSPart, ICMSST, ICMSSN101…900).
  const icms = filho(imp, 'ICMS')?.filhos[0] ?? null;
  const ipi = filho(imp, 'IPI', 'IPITrib');
  const descricao = t(prod, 'xProd');
  const informacaoAdicional = t(det, 'infAdProd');
  const quebra = layout.quebraDescricao ?? ((v: string) => quebraTexto(v, layout.caracteresDescricao));
  const descricaoLinhas = [...quebra(descricao), ...quebra(informacaoAdicional)];
  const codigo = t(prod, 'cProd');
  const codigoLinhas = codigo ? (layout.quebraCodigo?.(codigo) ?? [codigo]) : [''];
  const situacaoTrib = t(icms, 'CST') || t(icms, 'CSOSN');
  return {
    nItem: det.atributos.nItem ?? '',
    codigo,
    descricao,
    informacaoAdicional,
    descricaoLinhas: descricaoLinhas.length ? descricaoLinhas : [''],
    codigoLinhas: codigoLinhas.length ? codigoLinhas : [''],
    ncm: t(prod, 'NCM'),
    cst: situacaoTrib ? `${t(icms, 'orig')}${situacaoTrib}` : '',
    cfop: t(prod, 'CFOP'),
    unidade: t(prod, 'uCom'),
    quantidade: t(prod, 'qCom') ? formataDecimal(t(prod, 'qCom'), 0) : '',
    valorUnitario: t(prod, 'vUnCom') ? formataDecimal(t(prod, 'vUnCom'), 2) : '',
    valorTotal: moeda(t(prod, 'vProd')),
    valorDesconto: imposto(t(prod, 'vDesc')),
    baseIcms: imposto(t(icms, 'vBC')),
    valorIcms: imposto(t(icms, 'vICMS')),
    valorIpi: imposto(t(ipi, 'vIPI')),
    aliquotaIcms: imposto(t(icms, 'pICMS')),
    aliquotaIpi: imposto(t(ipi, 'pIPI')),
  };
}

function observacoes(no: NoXml | null, nome: string): string[] {
  return filhos(no, nome)
    .map((o) => {
      const campo = o.atributos.xCampo ?? '';
      const valor = t(o, 'xTexto');
      return campo && valor ? `${campo}: ${valor}` : valor;
    })
    .filter(Boolean);
}

// ── Folhas ──────────────────────────────────────────────────────────────────

/** Linhas que o item ocupa na tabela: a maior entre descrição e código. */
export const linhasDoItem = (it: Pick<ItemDanfe, 'descricaoLinhas'> & Partial<Pick<ItemDanfe, 'codigoLinhas'>>) =>
  Math.max(1, it.descricaoLinhas.length, it.codigoLinhas?.length ?? 1);

/**
 * Divide itens e dados adicionais em folhas. Um item nunca é partido entre
 * folhas; a ordem do XML é mantida; nada se perde nem se repete. A folha 1
 * tem todos os quadros; as seguintes, cabeçalho + continuação dos itens e,
 * no fim, a continuação dos dados adicionais que não couberam na folha 1.
 */
export function paginaDanfe(
  itens: ItemDanfe[],
  adicionais: AdicionaisDanfe,
  layout: LayoutDanfe = LAYOUT_PADRAO,
): FolhaDanfe[] {
  const capPrimeira = Math.max(1, layout.linhasItensPrimeira);
  const capDemais = Math.max(1, layout.linhasItensDemais);
  type Parcial = { itens: ItemDanfe[]; linhasItens: number; adicionais: string[]; fisco: string[] };
  const folhas: Parcial[] = [{ itens: [], linhasItens: 0, adicionais: [], fisco: [] }];

  for (const it of itens) {
    let atual = folhas[folhas.length - 1];
    const cap = folhas.length === 1 ? capPrimeira : capDemais;
    const linhas = linhasDoItem(it);
    // Folha já tem item e este não cabe → próxima. Item maior que a folha
    // inteira vai sozinho numa folha (não se parte nem trava).
    if (atual.itens.length > 0 && atual.linhasItens + linhas > cap) {
      atual = { itens: [], linhasItens: 0, adicionais: [], fisco: [] };
      folhas.push(atual);
    }
    atual.itens.push(it);
    atual.linhasItens += linhas;
  }

  const capAdic = Math.max(1, layout.linhasAdicionaisPrimeira);
  const compl = layout.quebraAdicionais?.(adicionais.complementares) ?? quebraTexto(adicionais.complementares, layout.caracteresAdicionais);
  const fisco = layout.quebraFisco?.(adicionais.fisco) ?? quebraTexto(adicionais.fisco, layout.caracteresFisco);
  folhas[0].adicionais = compl.slice(0, capAdic);
  folhas[0].fisco = fisco.slice(0, capAdic);
  const sobra = [
    ...compl.slice(capAdic),
    ...(fisco.length > capAdic ? ['RESERVADO AO FISCO (continuação):', ...fisco.slice(capAdic)] : []),
  ];

  // Continuação dos dados adicionais: aproveita o fim da última folha de
  // itens (se não for a 1) e abre folhas novas se precisar.
  const titulo = Math.max(0, layout.linhasTituloContinuacao);
  const porFolha = Math.max(1, capDemais - titulo);
  let resto = sobra;
  if (resto.length && folhas.length > 1) {
    const ultima = folhas[folhas.length - 1];
    const livre = capDemais - ultima.linhasItens - titulo;
    if (livre > 0) {
      ultima.adicionais = resto.slice(0, livre);
      resto = resto.slice(livre);
    }
  }
  while (resto.length) {
    folhas.push({ itens: [], linhasItens: 0, adicionais: resto.slice(0, porFolha), fisco: [] });
    resto = resto.slice(porFolha);
  }

  const total = folhas.length;
  return folhas.map((f, i) => ({ numero: i + 1, total, rotulo: `Folha ${i + 1} / ${total}`, ...f }));
}

// ── Montagem ────────────────────────────────────────────────────────────────

export function montaDanfe(xml: string, opcoes: OpcoesDanfe = {}): ResultadoDanfe {
  const layout: LayoutDanfe = { ...LAYOUT_PADRAO, ...opcoes.layout };
  let raiz: NoXml;
  try {
    raiz = leXml(xml, LIMITE_XML_BYTES);
  } catch (e) {
    return { tipo: 'invalido', motivo: e instanceof XmlInvalido ? `XML mal formado (${e.message})` : 'XML ilegível' };
  }
  if (raiz.nome !== 'nfeProc') return { tipo: 'invalido', motivo: `raiz "${raiz.nome}" (esperado nfeProc)` };
  const inf = filho(raiz, 'NFe', 'infNFe');
  if (!inf) return { tipo: 'invalido', motivo: 'nfeProc sem NFe/infNFe' };
  const m = /^NFe(\d{44})$/.exec(inf.atributos.Id ?? '');
  if (!m) return { tipo: 'invalido', motivo: 'infNFe sem Id de chave válido' };
  const chave = m[1];
  const prot = filho(raiz, 'protNFe', 'infProt');
  if (!prot) return { tipo: 'invalido', motivo: 'nfeProc sem protocolo (protNFe/infProt)' };
  if (t(prot, 'chNFe') !== chave) return { tipo: 'invalido', motivo: 'protocolo de outra chave' };
  if (!CSTAT_AUTORIZADA.has(t(prot, 'cStat'))) return { tipo: 'invalido', motivo: 'NF-e não autorizada (cStat)' };
  if (!t(prot, 'nProt')) return { tipo: 'invalido', motivo: 'protocolo sem número' };
  const ide = filho(inf, 'ide');
  if (t(ide, 'mod') !== '55') return { tipo: 'invalido', motivo: 'não é NF-e modelo 55' };

  const emit = filho(inf, 'emit');
  const ufEmit = t(emit, 'enderEmit', 'UF');
  const emitente: EmitenteDanfe = {
    nome: t(emit, 'xNome'),
    fantasia: t(emit, 'xFant'),
    documento: documentoDe(emit),
    inscricaoEstadual: formataIe(t(emit, 'IE'), ufEmit),
    inscricaoEstadualSt: formataIe(t(emit, 'IEST'), ufEmit),
    inscricaoMunicipal: t(emit, 'IM'),
    endereco: endereco(filho(emit, 'enderEmit')),
  };

  const dest = filho(inf, 'dest');
  const ufDest = t(dest, 'enderDest', 'UF');
  const destinatario: DestinatarioDanfe = {
    nome: t(dest, 'xNome'),
    documento: documentoDe(dest),
    inscricaoEstadual: formataIe(t(dest, 'IE'), ufDest),
    email: t(dest, 'email'),
    endereco: endereco(filho(dest, 'enderDest')),
  };

  const dhEmi = t(ide, 'dhEmi');
  const dhSaiEnt = t(ide, 'dhSaiEnt');
  const dhRecbto = t(prot, 'dhRecbto');
  const dhCont = t(ide, 'dhCont');
  const tpEmis = t(ide, 'tpEmis');
  const tpAmb = t(ide, 'tpAmb');
  const identificacao: IdentificacaoDanfe = {
    numero: formataNumeroNota(t(ide, 'nNF')),
    serie: t(ide, 'serie'),
    modelo: t(ide, 'mod'),
    tipoOperacao: t(ide, 'tpNF'),
    naturezaOperacao: t(ide, 'natOp'),
    chave,
    chaveFormatada: formataChave(chave),
    codigoBarras: chave,
    protocolo: t(prot, 'nProt'),
    dataProtocolo: formataData(dhRecbto),
    horaProtocolo: formataHora(dhRecbto),
    dataEmissao: formataData(dhEmi),
    horaEmissao: formataHora(dhEmi),
    dataSaidaEntrada: formataData(dhSaiEnt),
    horaSaidaEntrada: formataHora(dhSaiEnt),
    ambiente: tpAmb,
    tipoEmissao: tpEmis,
    dataContingencia: formataData(dhCont),
    horaContingencia: formataHora(dhCont),
    justificativaContingencia: t(ide, 'xJust'),
  };

  const cobr = filho(inf, 'cobr');
  const fat = filho(cobr, 'fat');
  const fatura: FaturaDanfe | null = fat
    ? { numero: t(fat, 'nFat'), valorOriginal: moeda(t(fat, 'vOrig')), valorDesconto: moeda(t(fat, 'vDesc')), valorLiquido: moeda(t(fat, 'vLiq')) }
    : null;
  const duplicatas = filhos(cobr, 'dup').map((d) => ({
    numero: t(d, 'nDup'),
    vencimento: formataData(t(d, 'dVenc')),
    valor: moeda(t(d, 'vDup')),
  }));
  const pagamentos = filhos(filho(inf, 'pag'), 'detPag').map((p) => {
    const codigo = t(p, 'tPag');
    return { codigo, forma: t(p, 'xPag') || FORMA_PAGAMENTO[codigo] || codigo, indicador: t(p, 'indPag'), valor: moeda(t(p, 'vPag')) };
  });

  const tot = filho(inf, 'total', 'ICMSTot');
  const impostos: ImpostosDanfe = {
    baseIcms: imposto(t(tot, 'vBC')),
    valorIcms: imposto(t(tot, 'vICMS')),
    valorIcmsDesonerado: imposto(t(tot, 'vICMSDeson')),
    valorFcp: imposto(t(tot, 'vFCP')),
    baseIcmsSt: imposto(t(tot, 'vBCST')),
    valorIcmsSt: imposto(t(tot, 'vST')),
    valorFcpSt: imposto(t(tot, 'vFCPST')),
    valorProdutos: moeda(t(tot, 'vProd')),
    valorFrete: imposto(t(tot, 'vFrete')),
    valorSeguro: imposto(t(tot, 'vSeg')),
    valorDesconto: imposto(t(tot, 'vDesc')),
    outrasDespesas: imposto(t(tot, 'vOutro')),
    valorII: imposto(t(tot, 'vII')),
    valorIpi: imposto(t(tot, 'vIPI')),
    valorIpiDevolvido: imposto(t(tot, 'vIPIDevol')),
    valorPis: imposto(t(tot, 'vPIS')),
    valorCofins: imposto(t(tot, 'vCOFINS')),
    valorTotalNota: moeda(t(tot, 'vNF')),
    valorAproximadoTributos: imposto(t(tot, 'vTotTrib')),
  };

  const issTot = filho(inf, 'total', 'ISSQNtot');
  const issqn: IssqnDanfe | null = issTot
    ? { inscricaoMunicipal: emitente.inscricaoMunicipal, valorServicos: moeda(t(issTot, 'vServ')), baseIssqn: moeda(t(issTot, 'vBC')), valorIssqn: moeda(t(issTot, 'vISS')) }
    : null;

  const transp = filho(inf, 'transp');
  const transporta = filho(transp, 'transporta');
  const veic = filho(transp, 'veicTransp');
  const modFrete = t(transp, 'modFrete');
  const transporte: TransporteDanfe = {
    modalidade: modFrete,
    modalidadeDescricao: MODALIDADE_FRETE[modFrete] ?? '',
    nome: t(transporta, 'xNome'),
    documento: documentoDe(transporta),
    inscricaoEstadual: formataIe(t(transporta, 'IE'), t(transporta, 'UF')),
    endereco: t(transporta, 'xEnder'),
    municipio: t(transporta, 'xMun'),
    uf: t(transporta, 'UF'),
    placa: t(veic, 'placa'),
    placaUf: t(veic, 'UF'),
    codigoAntt: t(veic, 'RNTC'),
    volumes: filhos(transp, 'vol').map((v) => ({
      quantidade: t(v, 'qVol'),
      especie: t(v, 'esp'),
      marca: t(v, 'marca'),
      numeracao: t(v, 'nVol'),
      pesoBruto: t(v, 'pesoB') ? formataDecimal(t(v, 'pesoB'), 3) : '',
      pesoLiquido: t(v, 'pesoL') ? formataDecimal(t(v, 'pesoL'), 3) : '',
    })),
  };

  const itens = filhos(inf, 'det').map((d) => item(d, layout));

  const infAdic = filho(inf, 'infAdic');
  const adicionais: AdicionaisDanfe = {
    complementares: [t(infAdic, 'infCpl'), ...observacoes(infAdic, 'obsCont')].filter(Boolean).join('\n'),
    fisco: [t(infAdic, 'infAdFisco'), ...observacoes(infAdic, 'obsFisco')].filter(Boolean).join('\n'),
  };

  const homologacao = tpAmb === '2';
  const cancelada = opcoes.cancelada === true;
  const contingencia = tpEmis !== '' && tpEmis !== '1';
  const marcas = [
    ...(cancelada ? [MARCA_CANCELADA] : []),
    ...(homologacao ? [MARCA_HOMOLOGACAO] : []),
    ...(contingencia ? [MARCA_CONTINGENCIA] : []),
  ];

  return {
    tipo: 'ok',
    danfe: {
      canhoto: {
        emitente: emitente.nome,
        destinatario: destinatario.nome,
        numero: identificacao.numero,
        serie: identificacao.serie,
        dataEmissao: identificacao.dataEmissao,
        valorTotal: impostos.valorTotalNota,
      },
      emitente,
      identificacao,
      destinatario,
      fatura,
      duplicatas,
      pagamentos,
      impostos,
      issqn,
      transporte,
      itens,
      adicionais,
      situacao: { homologacao, cancelada, contingencia, marcas },
      folhas: paginaDanfe(itens, adicionais, layout),
    },
  };
}
