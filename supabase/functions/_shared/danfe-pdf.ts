// PDF do DANFE (6E.5): XML autorizado → PDF A4 retrato, gerado na hora (nada
// é guardado). Roda igual na Edge (Deno) e no Vitest.
//
//   planejaDanfe   modelo (danfe-modelo.ts) → plano de desenho: textos,
//                  caixas, logo e barras com posição. Puro e testável.
//   geraDanfePdf   XML → modelo → plano → PDF (pdf-lib).
//
// Fixos (não vêm do XML): logomarca e site (danfe-identidade.ts), rótulos dos
// quadros e as marcas d'água. Todo o resto sai do modelo; o que não couber no
// espaço é REDUZIDO (fonte menor) e, só em último caso, cortado — e então
// registrado em `avisos` (sem o conteúdo).
//
// Coordenadas do plano: pontos (1/72"), y medido a partir do TOPO da folha
// (o desenho converte para a origem embaixo do PDF).

import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFImage, type PDFPage } from 'npm:pdf-lib@1.17.1';
import {
  LAYOUT_PADRAO,
  MARCA_CANCELADA,
  MARCA_CONTINGENCIA,
  MARCA_HOMOLOGACAO,
  linhasDoItem,
  montaDanfe,
  paginaDanfe,
  type Danfe,
  type FolhaDanfe,
  type ItemDanfe,
  type LayoutDanfe,
} from './danfe-modelo.ts';
import { larguras128C } from './codigo-barras-128.ts';
import { LOGO_PNG_BASE64, SITE_EMITENTE } from './danfe-identidade.ts';

// ── Plano ───────────────────────────────────────────────────────────────────

export type Fonte = 'R' | 'B' | 'M';
type Cor = [number, number, number];

export type Comando =
  | { t: 'texto'; x: number; y: number; texto: string; fonte: Fonte; tamanho: number; largura: number; cor?: Cor; opacidade?: number; rotacao?: number }
  | { t: 'ret'; x: number; y: number; w: number; h: number; espessura: number }
  | { t: 'linha'; x1: number; y1: number; x2: number; y2: number; espessura: number; tracejado?: boolean; cinza?: number }
  | { t: 'imagem'; x: number; y: number; w: number; h: number }
  | { t: 'barras'; x: number; y: number; h: number; modulo: number; larguras: number[] };

export interface PaginaPlano {
  comandos: Comando[];
  /** Topo da área de itens e o limite de baixo que nenhum item pode passar. */
  inicioItens: number;
  limiteItens: number;
  /** Onde o último item desta folha termina. */
  fimItens: number;
}

export interface PlanoDanfe {
  paginas: PaginaPlano[];
  folhas: FolhaDanfe[];
  /** Textos que não couberam nem com a fonte mínima (só o rótulo do campo). */
  avisos: string[];
}

export interface Medidor {
  largura(texto: string, fonte: Fonte, tamanho: number): number;
  /** Troca o que a fonte não tem (fora do WinAnsi) por "?" e controles por espaço. */
  limpa(texto: string): string;
}

// ── Geometria (A4 retrato) ──────────────────────────────────────────────────

export const A4 = { w: 595.28, h: 841.89 };
const M = 15;
const CW = A4.w - 2 * M;
const TOPO = 15;
const BASE = A4.h - 15;
/** Linha da tabela de itens (e da continuação dos dados adicionais). */
export const LINHA_ITEM = 7.6;
const FONTE_ITEM = 6;
/** Quadro de dados adicionais da folha 1: Courier, como na referência. */
const LINHA_ADIC = 7;
const FONTE_ADIC = 6.5;
const LINHAS_ADIC = 12;
const L_COMPL = 380;
const ROTULO = 5;
const VALOR = 7.5;
const MINIMO = 4;

interface Coluna { r: string[]; w: number; a: 'esq' | 'dir' | 'centro'; v?: (it: ItemDanfe) => string }
const COLUNAS: Coluna[] = [
  { r: ['CÓDIGO'], w: 42, a: 'esq' },
  { r: ['DESCRIÇÃO DO PRODUTO / SERVIÇO'], w: 0, a: 'esq' },
  { r: ['NCM/SH'], w: 34, a: 'centro', v: (i) => i.ncm },
  { r: ['CST'], w: 20, a: 'centro', v: (i) => i.cst },
  { r: ['CFOP'], w: 20, a: 'centro', v: (i) => i.cfop },
  { r: ['UN'], w: 18, a: 'centro', v: (i) => i.unidade },
  { r: ['QUANT.'], w: 34, a: 'dir', v: (i) => i.quantidade },
  { r: ['VALOR', 'UNIT.'], w: 38, a: 'dir', v: (i) => i.valorUnitario },
  { r: ['VALOR', 'DESC.'], w: 30, a: 'dir', v: (i) => i.valorDesconto },
  { r: ['VALOR', 'TOTAL'], w: 38, a: 'dir', v: (i) => i.valorTotal },
  { r: ['B.CÁLC.', 'ICMS'], w: 36, a: 'dir', v: (i) => i.baseIcms },
  { r: ['VALOR', 'ICMS'], w: 32, a: 'dir', v: (i) => i.valorIcms },
  { r: ['VALOR', 'IPI'], w: 28, a: 'dir', v: (i) => i.valorIpi },
  { r: ['ALÍQ.', 'ICMS'], w: 21, a: 'dir', v: (i) => i.aliquotaIcms },
  { r: ['ALÍQ.', 'IPI'], w: 20, a: 'dir', v: (i) => i.aliquotaIpi },
];
COLUNAS[1].w = CW - COLUNAS.reduce((s, c) => s + c.w, 0);

/** Quebra por largura medida (mesma regra de quebraTexto, com a fonte real). */
export function quebraPorLargura(valor: string, max: number, medir: (s: string) => number): string[] {
  const linhas: string[] = [];
  for (const paragrafo of valor.split(/\r?\n/)) {
    let atual = '';
    for (const palavra of paragrafo.split(/\s+/).filter(Boolean)) {
      let p = palavra;
      while (medir(p) > max) {
        if (atual) { linhas.push(atual); atual = ''; }
        let n = p.length - 1;
        while (n > 1 && medir(p.slice(0, n)) > max) n--;
        linhas.push(p.slice(0, n));
        p = p.slice(n);
      }
      if (!p) continue;
      if (!atual) atual = p;
      else if (medir(`${atual} ${p}`) <= max) atual += ` ${p}`;
      else { linhas.push(atual); atual = p; }
    }
    if (atual) linhas.push(atual);
  }
  return linhas;
}

/** Quebras com a fonte real, para o modelo e a paginação. */
export function layoutDoPdf(med: Medidor): Partial<LayoutDanfe> {
  const q = (fonte: Fonte, tam: number, w: number) => (s: string) => quebraPorLargura(med.limpa(s), w, (x) => med.largura(x, fonte, tam));
  return {
    linhasAdicionaisPrimeira: LINHAS_ADIC,
    linhasTituloContinuacao: 2,
    quebraDescricao: q('R', FONTE_ITEM, COLUNAS[1].w - 4),
    quebraCodigo: q('R', FONTE_ITEM, COLUNAS[0].w - 4),
    quebraAdicionais: q('M', FONTE_ADIC, L_COMPL - 6),
    quebraFisco: q('M', FONTE_ADIC, CW - L_COMPL - 6),
  };
}

// ── Construção de uma folha ─────────────────────────────────────────────────

class Folha {
  comandos: Comando[] = [];
  constructor(private med: Medidor, private avisos: string[]) {}

  /** Texto numa área [x, x+w]: reduz até MINIMO; se ainda não couber, corta. */
  texto(x: number, y: number, w: number, valor: string, fonte: Fonte, tam: number, a: 'esq' | 'dir' | 'centro' = 'esq', rotulo = 'texto') {
    let s = this.med.limpa(valor);
    if (!s) return;
    let t = tam;
    while (t > MINIMO && this.med.largura(s, fonte, t) > w) t = Math.max(MINIMO, t - 0.25);
    if (this.med.largura(s, fonte, t) > w) {
      while (s.length > 1 && this.med.largura(s, fonte, t) > w) s = s.slice(0, -1);
      this.avisos.push(`texto cortado: ${rotulo}`);
    }
    const largura = this.med.largura(s, fonte, t);
    const px = a === 'esq' ? x : a === 'dir' ? x + w - largura : x + (w - largura) / 2;
    this.comandos.push({ t: 'texto', x: px, y, texto: s, fonte, tamanho: t, largura });
  }

  ret(x: number, y: number, w: number, h: number, espessura = 0.6) {
    this.comandos.push({ t: 'ret', x, y, w, h, espessura });
  }

  linha(x1: number, y1: number, x2: number, y2: number, espessura = 0.6, extra: { tracejado?: boolean; cinza?: number } = {}) {
    this.comandos.push({ t: 'linha', x1, y1, x2, y2, espessura, ...extra });
  }

  celula(x: number, y: number, w: number, h: number, rotulo: string, valor: string, o: { a?: 'esq' | 'dir' | 'centro'; tam?: number; fonte?: Fonte } = {}) {
    this.ret(x, y, w, h);
    this.texto(x + 2, y + 5.5, w - 4, rotulo, 'R', ROTULO, 'esq', rotulo);
    this.texto(x + 2, y + h - 4.5, w - 4, valor, o.fonte ?? 'R', o.tam ?? VALOR, o.a ?? 'esq', rotulo);
  }

  /** Linha de células que somam a largura útil. */
  celulas(y: number, h: number, campos: Array<[string, string, number?]>, o: { a?: 'esq' | 'dir' | 'centro' } = {}) {
    let x = M;
    const fixas = campos.reduce((s, c) => s + (c[2] ?? 0), 0);
    const livres = campos.filter((c) => c[2] === undefined).length;
    const wLivre = livres ? (CW - fixas) / livres : 0;
    for (const [rotulo, valor, w] of campos) {
      const largura = w ?? wLivre;
      this.celula(x, y, largura, h, rotulo, valor, o);
      x += largura;
    }
    return y + h;
  }

  titulo(y: number, s: string) {
    this.texto(M, y + 6.3, CW, s, 'B', 6, 'esq', s);
    return y + 8;
  }
}

// ── Quadros ─────────────────────────────────────────────────────────────────

const junta = (partes: string[], sep: string) => partes.filter(Boolean).join(sep);

function canhoto(f: Folha, d: Danfe, y: number): number {
  const wR = 115;
  const wL = CW - wR;
  f.ret(M, y, wL, 26);
  f.texto(M + 2, y + 9, wL - 4, `Recebemos de ${d.canhoto.emitente} os produtos constantes da NOTA FISCAL indicada abaixo`, 'R', 6.5, 'esq', 'canhoto');
  f.texto(M + 2, y + 19, wL - 4, junta([
    d.canhoto.dataEmissao && `EMISSÃO: ${d.canhoto.dataEmissao}`,
    d.canhoto.valorTotal && `VALOR TOTAL: R$ ${d.canhoto.valorTotal}`,
    d.canhoto.destinatario && `DESTINATÁRIO: ${d.canhoto.destinatario}`,
  ], '   '), 'R', 6.5, 'esq', 'canhoto');
  f.celula(M, y + 26, 110, 20, 'DATA DE RECEBIMENTO', '');
  f.celula(M + 110, y + 26, wL - 110, 20, 'IDENTIFICAÇÃO E ASSINATURA DO RECEBEDOR', '');
  f.ret(M + wL, y, wR, 46);
  f.texto(M + wL, y + 15, wR, 'NF-e', 'B', 11, 'centro');
  f.texto(M + wL, y + 28, wR, `Nº ${d.canhoto.numero}`, 'B', 9, 'centro');
  f.texto(M + wL, y + 39, wR, d.canhoto.serie ? `SÉRIE ${d.canhoto.serie}` : '', 'B', 9, 'centro');
  f.linha(M, y + 51, M + CW, y + 51, 0.5, { tracejado: true });
  return y + 56;
}

function cabecalho(f: Folha, d: Danfe, folha: FolhaDanfe, y: number, med: Medidor): number {
  const wE = 232;
  const wD = 100;
  const wC = CW - wE - wD;
  const hT = 96;
  const e = d.emitente;
  const id = d.identificacao;

  // Emitente: logomarca fixa + dados do XML + site fixo.
  f.ret(M, y, wE, hT);
  const lado = 54;
  f.comandos.push({ t: 'imagem', x: M + 5, y: y + (hT - lado) / 2, w: lado, h: lado });
  const xT = M + 64;
  const wT = wE - 68;
  const nome = quebraPorLargura(med.limpa(e.nome), wT, (s) => med.largura(s, 'B', 8.5)).slice(0, 3);
  const end = e.endereco;
  const linhas = [
    junta([junta([end.logradouro, end.numero], ', '), end.complemento], ' - '),
    end.bairro,
    junta([junta([end.municipio, end.uf], ' - '), end.cep && `CEP ${end.cep}`], ' - '),
    end.fone && `Fone: ${end.fone}`,
    SITE_EMITENTE,
  ].filter(Boolean);
  const altura = nome.length * 10 + linhas.length * 8.5;
  let yT = y + (hT - altura) / 2 + 7;
  for (const l of nome) { f.texto(xT, yT, wT, l, 'B', 8.5, 'esq', 'emitente'); yT += 10; }
  for (const l of linhas) { f.texto(xT, yT, wT, l, 'R', 6.5, 'esq', 'emitente'); yT += 8.5; }

  // DANFE.
  const xD = M + wE;
  f.ret(xD, y, wD, hT);
  f.texto(xD, y + 16, wD, 'DANFE', 'B', 13, 'centro');
  f.texto(xD, y + 26, wD, 'Documento Auxiliar da', 'R', 7, 'centro');
  f.texto(xD, y + 34, wD, 'Nota Fiscal Eletrônica', 'R', 7, 'centro');
  f.texto(xD + 10, y + 48, 55, '0 - ENTRADA', 'R', 6.5);
  f.texto(xD + 10, y + 57, 55, '1 - SAÍDA', 'R', 6.5);
  f.ret(xD + 70, y + 42, 18, 18);
  f.texto(xD + 70, y + 55.5, 18, id.tipoOperacao, 'B', 11, 'centro', 'tipo de operação');
  f.texto(xD, y + 74, wD, `Nº ${id.numero}`, 'B', 9, 'centro', 'número');
  f.texto(xD, y + 84, wD, id.serie ? `SÉRIE ${id.serie}` : '', 'B', 8, 'centro', 'série');
  f.texto(xD, y + 93, wD, folha.rotulo.toUpperCase(), 'B', 8, 'centro');

  // Código de barras da chave, chave e consulta.
  const xC = xD + wD;
  f.ret(xC, y, wC, 50);
  f.texto(xC + 2, y + 5.5, wC - 4, 'CONTROLE DO FISCO', 'R', ROTULO);
  const barras = larguras128C(id.codigoBarras);
  const modulos = barras.reduce((s, v) => s + v, 0);
  const modulo = (wC - 6) / (modulos + 20); // 10 módulos de silêncio de cada lado
  f.comandos.push({ t: 'barras', x: xC + (wC - modulos * modulo) / 2, y: y + 9, h: 36, modulo, larguras: barras });
  f.celula(xC, y + 50, wC, 24, 'CHAVE DE ACESSO', id.chaveFormatada, { a: 'centro', fonte: 'B', tam: 8 });
  f.ret(xC, y + 74, wC, 22);
  f.texto(xC, y + 83, wC, 'Consulta de autenticidade no portal nacional da NF-e', 'B', 6.5, 'centro');
  f.texto(xC, y + 91.5, wC, 'www.nfe.fazenda.gov.br/portal ou no site da Sefaz Autorizadora', 'B', 6.5, 'centro');

  let yy = y + hT;
  f.celula(M, yy, wE + wD, 20, 'NATUREZA DA OPERAÇÃO', id.naturezaOperacao);
  f.celula(xC, yy, wC, 20, 'PROTOCOLO DE AUTORIZAÇÃO DE USO', junta([id.protocolo, id.dataProtocolo, id.horaProtocolo], '  '), { a: 'centro', fonte: 'B' });
  yy += 20;
  return f.celulas(yy, 20, [
    ['INSCRIÇÃO ESTADUAL', e.inscricaoEstadual],
    ['INSCRIÇÃO ESTADUAL DO SUBST. TRIBUTÁRIO', e.inscricaoEstadualSt],
    ['CNPJ / CPF', e.documento],
  ]);
}

function destinatario(f: Folha, d: Danfe, y: number): number {
  const de = d.destinatario;
  const id = d.identificacao;
  const en = de.endereco;
  y = f.titulo(y, 'DESTINATÁRIO / REMETENTE');
  const wDt = CW - 475;
  y = f.celulas(y, 20, [['NOME / RAZÃO SOCIAL', de.nome, 345], ['CNPJ / CPF', de.documento, 130], ['DATA DA EMISSÃO', id.dataEmissao, wDt]]);
  y = f.celulas(y, 20, [
    ['ENDEREÇO', junta([junta([en.logradouro, en.numero], ', '), en.complemento], ' - '), 245],
    ['BAIRRO / DISTRITO', en.bairro, 140], ['CEP', en.cep, 90], ['DATA DA SAÍDA / ENTRADA', id.dataSaidaEntrada, wDt],
  ]);
  return f.celulas(y, 20, [
    ['MUNICÍPIO', en.municipio, 185], ['FONE / FAX', en.fone, 120], ['UF', en.uf, 30],
    ['INSCRIÇÃO ESTADUAL', de.inscricaoEstadual, 140], ['HORA DA SAÍDA / ENTRADA', id.horaSaidaEntrada, wDt],
  ]);
}

function fatura(f: Folha, d: Danfe, y: number, med: Medidor): number {
  y = f.titulo(y, 'FATURA / DUPLICATAS / CONDIÇÃO DE PAGAMENTO');
  const textos: string[] = [];
  if (d.fatura) {
    textos.push(junta([
      d.fatura.numero && `FATURA Nº ${d.fatura.numero}`,
      d.fatura.valorOriginal && `VALOR ORIGINAL: ${d.fatura.valorOriginal}`,
      d.fatura.valorDesconto && `DESCONTO: ${d.fatura.valorDesconto}`,
      d.fatura.valorLiquido && `VALOR LÍQUIDO: ${d.fatura.valorLiquido}`,
    ], '   '));
  }
  if (d.pagamentos.length) {
    const pags = d.pagamentos.map((p) =>
      junta([`${p.forma}${p.indicador === '0' ? ' (à vista)' : p.indicador === '1' ? ' (a prazo)' : ''}`, p.valor && `R$ ${p.valor}`], ': '));
    textos.push(...quebraPorLargura(med.limpa(`PAGAMENTO: ${pags.join('; ')}`), CW - 4, (s) => med.largura(s, 'R', 6.5)));
  }
  const linhas = textos.filter(Boolean);
  const h = Math.max(12, 4 + linhas.length * 8);
  f.ret(M, y, CW, h);
  linhas.forEach((l, i) => f.texto(M + 2, y + 9 + i * 8, CW - 4, l, 'R', 6.5, 'esq', 'fatura/pagamento'));
  y += h;
  const porLinha = 6;
  const w = CW / porLinha;
  for (let i = 0; i < d.duplicatas.length; i += porLinha) {
    d.duplicatas.slice(i, i + porLinha).forEach((dup, j) => {
      const x = M + j * w;
      f.ret(x, y, w, 24);
      [dup.numero && `Nº ${dup.numero}`, dup.vencimento && `Venc.: ${dup.vencimento}`, dup.valor && `Valor: ${dup.valor}`]
        .filter(Boolean)
        .forEach((l, k) => f.texto(x + 2, y + 7 + k * 7, w - 4, l as string, 'R', 6, 'esq', 'duplicata'));
    });
    y += 24;
  }
  return y;
}

function impostos(f: Folha, d: Danfe, y: number): number {
  const i = d.impostos;
  y = f.titulo(y, 'CÁLCULO DO IMPOSTO');
  y = f.celulas(y, 20, [
    ['BASE DE CÁLC. DO ICMS', i.baseIcms], ['VALOR DO ICMS', i.valorIcms], ['BASE DE CÁLC. ICMS S.T.', i.baseIcmsSt],
    ['VALOR DO ICMS SUBST.', i.valorIcmsSt], ['V. IMP. IMPORTAÇÃO', i.valorII], ['VALOR DO FCP', i.valorFcp],
    ['V. APROX. TRIBUTOS', i.valorAproximadoTributos], ['V. TOTAL PRODUTOS', i.valorProdutos],
  ], { a: 'dir' });
  const w = CW / 8;
  y = f.celulas(y, 20, [
    ['VALOR DO FRETE', i.valorFrete, w], ['VALOR DO SEGURO', i.valorSeguro, w], ['DESCONTO', i.valorDesconto, w],
    ['OUTRAS DESPESAS', i.outrasDespesas, w], ['VALOR TOTAL DO IPI', i.valorIpi, w], ['VALOR DO PIS', i.valorPis, w],
    ['VALOR DA COFINS', i.valorCofins, w],
  ], { a: 'dir' }) - 20;
  f.celula(M + 7 * w, y, w, 20, 'V. TOTAL DA NOTA', i.valorTotalNota, { a: 'dir', fonte: 'B' });
  y += 20;
  const extras: Array<[string, string, number]> = (
    [['V. ICMS DESONERADO', i.valorIcmsDesonerado], ['VALOR DO FCP S.T.', i.valorFcpSt], ['V. IPI DEVOLVIDO', i.valorIpiDevolvido]] as Array<[string, string]>
  ).filter(([, v]) => v).map(([r, v]) => [r, v, w]);
  if (extras.length) y = f.celulas(y, 20, extras, { a: 'dir' });
  return y;
}

function transporte(f: Folha, d: Danfe, y: number): number {
  const t = d.transporte;
  y = f.titulo(y, 'TRANSPORTADOR / VOLUMES TRANSPORTADOS');
  const wDoc = CW - 440;
  y = f.celulas(y, 20, [
    ['NOME / RAZÃO SOCIAL', t.nome, 170], ['FRETE POR CONTA', junta([t.modalidade, t.modalidadeDescricao], ' - '), 125],
    ['CÓDIGO ANTT', t.codigoAntt, 60], ['PLACA DO VEÍCULO', t.placa, 60], ['UF', t.placaUf, 25], ['CNPJ / CPF', t.documento, wDoc],
  ]);
  y = f.celulas(y, 20, [['ENDEREÇO', t.endereco, 230], ['MUNICÍPIO', t.municipio, 185], ['UF', t.uf, 25], ['INSCRIÇÃO ESTADUAL', t.inscricaoEstadual, wDoc]]);
  const vols = t.volumes.length ? t.volumes : [{ quantidade: '', especie: '', marca: '', numeracao: '', pesoBruto: '', pesoLiquido: '' }];
  for (const v of vols) {
    y = f.celulas(y, 20, [
      ['QUANTIDADE', v.quantidade, 70], ['ESPÉCIE', v.especie, 100], ['MARCA', v.marca, 100], ['NUMERAÇÃO', v.numeracao, 120],
      ['PESO BRUTO', v.pesoBruto], ['PESO LÍQUIDO', v.pesoLiquido],
    ]);
  }
  return y;
}

function issqn(f: Folha, d: Danfe, y: number): number {
  if (!d.issqn) return y;
  y = f.titulo(y, 'CÁLCULO DO ISSQN');
  return f.celulas(y, 20, [
    ['INSCRIÇÃO MUNICIPAL', d.issqn.inscricaoMunicipal], ['VALOR TOTAL DOS SERVIÇOS', d.issqn.valorServicos],
    ['BASE DE CÁLCULO DO ISSQN', d.issqn.baseIssqn], ['VALOR DO ISSQN', d.issqn.valorIssqn],
  ], { a: 'dir' });
}

const ALTURA_ISSQN = 28;
const ALTURA_ADICIONAIS = 8 + 8 + LINHAS_ADIC * LINHA_ADIC + 3;

function adicionais(f: Folha, folha: FolhaDanfe, y: number) {
  y = f.titulo(y, 'DADOS ADICIONAIS');
  const h = ALTURA_ADICIONAIS - 8;
  f.ret(M, y, L_COMPL, h);
  f.texto(M + 2, y + 5.5, L_COMPL - 4, 'INFORMAÇÕES COMPLEMENTARES', 'R', ROTULO);
  folha.adicionais.forEach((l, i) => f.texto(M + 3, y + 8 + (i + 1) * LINHA_ADIC - 1, L_COMPL - 6, l, 'M', FONTE_ADIC, 'esq', 'informações complementares'));
  f.ret(M + L_COMPL, y, CW - L_COMPL, h);
  f.texto(M + L_COMPL + 2, y + 5.5, CW - L_COMPL - 4, 'RESERVADO AO FISCO', 'R', ROTULO);
  folha.fisco.forEach((l, i) => f.texto(M + L_COMPL + 3, y + 8 + (i + 1) * LINHA_ADIC - 1, CW - L_COMPL - 6, l, 'M', FONTE_ADIC, 'esq', 'reservado ao fisco'));
}

/** Título + cabeçalho da tabela de itens; devolve onde as linhas começam. */
function cabecalhoItens(f: Folha, y: number): number {
  y = f.titulo(y, 'DADOS DOS PRODUTOS / SERVIÇOS');
  let x = M;
  for (const c of COLUNAS) {
    f.ret(x, y, c.w, 16);
    c.r.forEach((l, i) => f.texto(x + 1, y + (c.r.length === 1 ? 10 : 7 + i * 6), c.w - 2, l, 'R', ROTULO, 'centro'));
    x += c.w;
  }
  return y + 16;
}

function itens(f: Folha, lista: ItemDanfe[], y: number): number {
  for (const it of lista) {
    const n = linhasDoItem(it);
    const base = (k: number) => y + (k + 1) * LINHA_ITEM - 2;
    it.codigoLinhas.forEach((l, k) => f.texto(M + 2, base(k), COLUNAS[0].w - 4, l, 'R', FONTE_ITEM, 'esq', 'código'));
    it.descricaoLinhas.forEach((l, k) => f.texto(M + COLUNAS[0].w + 2, base(k), COLUNAS[1].w - 4, l, 'R', FONTE_ITEM, 'esq', 'descrição'));
    let x = M + COLUNAS[0].w + COLUNAS[1].w;
    for (const c of COLUNAS.slice(2)) {
      f.texto(x + 2, base(0), c.w - 4, c.v!(it), 'R', FONTE_ITEM, c.a, c.r.join(' '));
      x += c.w;
    }
    y += n * LINHA_ITEM;
    f.linha(M, y, M + CW, y, 0.3, { cinza: 0.6 });
  }
  return y;
}

function grade(f: Folha, topo: number, fundo: number) {
  if (fundo <= topo) return;
  let x = M;
  for (const c of COLUNAS) { f.linha(x, topo, x, fundo, 0.6); x += c.w; }
  f.linha(M + CW, topo, M + CW, fundo, 0.6);
  f.linha(M, fundo, M + CW, fundo, 0.6);
}

function continuacao(f: Folha, linhas: string[], y: number) {
  f.texto(M, y + LINHA_ITEM + 2, CW, 'DADOS ADICIONAIS (CONTINUAÇÃO)', 'B', 6);
  const topo = y + LINHA_ITEM * 2 - 3;
  f.ret(M, topo, CW, linhas.length * LINHA_ITEM + 3);
  linhas.forEach((l, i) => f.texto(M + 3, topo + (i + 1) * LINHA_ITEM - 1, CW - 6, l, 'M', FONTE_ADIC, 'esq', 'informações complementares'));
}

function marcas(f: Folha, d: Danfe, med: Medidor) {
  const centro = (s: string, tam: number, cyTopo: number, cor: Cor, opacidade: number, angulo: number) => {
    const texto = med.limpa(s);
    const largura = med.largura(texto, 'B', tam);
    const r = (angulo * Math.PI) / 180;
    const cx = A4.w / 2;
    const cy = A4.h - cyTopo; // origem embaixo
    const x = cx - (largura / 2) * Math.cos(r) + tam * 0.35 * Math.sin(r);
    const yPdf = cy - (largura / 2) * Math.sin(r) - tam * 0.35 * Math.cos(r);
    f.comandos.push({ t: 'texto', x, y: A4.h - yPdf, texto, fonte: 'B', tamanho: tam, largura, cor, opacidade, rotacao: angulo });
  };
  const s = d.situacao;
  const [hPrincipal, hDetalhe] = MARCA_HOMOLOGACAO.split(' — ');
  const meio = A4.h / 2;
  if (s.cancelada) centro(MARCA_CANCELADA, 64, s.homologacao ? meio - 90 : meio, [0.85, 0.1, 0.1], 0.3, 30);
  if (s.homologacao) {
    const c = s.cancelada ? meio + 90 : meio;
    centro(hPrincipal, 56, c, [0.45, 0.45, 0.45], 0.25, 30);
    centro(hDetalhe, 16, c + 40, [0.45, 0.45, 0.45], 0.35, 30);
  }
  if (s.contingencia) centro(MARCA_CONTINGENCIA, 20, A4.h - 60, [0.45, 0.45, 0.45], 0.35, 0);
}

// ── Plano completo ──────────────────────────────────────────────────────────

interface Geometria { inicio1: number; limite1: number; inicioN: number; limiteN: number }

function folhaUm(f: Folha, d: Danfe, folha: FolhaDanfe, med: Medidor) {
  let y = canhoto(f, d, TOPO);
  y = cabecalho(f, d, folha, y, med);
  y = destinatario(f, d, y);
  y = fatura(f, d, y, med);
  y = impostos(f, d, y);
  y = transporte(f, d, y);
  const inicio = cabecalhoItens(f, y);
  const yAdic = BASE - ALTURA_ADICIONAIS;
  const yIss = d.issqn ? yAdic - ALTURA_ISSQN - 2 : yAdic;
  issqn(f, d, yIss);
  adicionais(f, folha, yAdic);
  return { inicio, limite: yIss - 3 };
}

function folhaN(f: Folha, d: Danfe, folha: FolhaDanfe, med: Medidor, comItens = true) {
  const y = cabecalho(f, d, folha, TOPO, med) + 4;
  // Folha só com a continuação dos dados adicionais: sem tabela de itens vazia.
  return { inicio: comItens ? cabecalhoItens(f, y) : y, limite: BASE };
}

export function planejaDanfe(d: Danfe, med: Medidor, layout: Partial<LayoutDanfe> = layoutDoPdf(med)): PlanoDanfe {
  // 1ª passada: só para medir onde a área de itens começa e termina.
  const vazio: FolhaDanfe = { numero: 1, total: 1, rotulo: 'Folha 1 / 1', itens: [], linhasItens: 0, adicionais: [], fisco: [] };
  const g1 = folhaUm(new Folha(med, []), d, vazio, med);
  const gN = folhaN(new Folha(med, []), d, vazio, med);
  const geo: Geometria = { inicio1: g1.inicio, limite1: g1.limite, inicioN: gN.inicio, limiteN: gN.limite };

  const folhas = paginaDanfe(d.itens, d.adicionais, {
    ...LAYOUT_PADRAO,
    ...layout,
    linhasItensPrimeira: Math.floor((geo.limite1 - geo.inicio1) / LINHA_ITEM),
    linhasItensDemais: Math.floor((geo.limiteN - geo.inicioN) / LINHA_ITEM),
  });

  const avisos: string[] = [];
  const paginas = folhas.map((folha) => {
    const f = new Folha(med, avisos);
    const { inicio, limite } = folha.numero === 1 ? folhaUm(f, d, folha, med) : folhaN(f, d, folha, med, folha.itens.length > 0);
    const fimItens = itens(f, folha.itens, inicio);
    // Folha 1: dados adicionais têm quadro próprio. Demais: continuação abaixo dos itens.
    const temContinuacao = folha.numero > 1 && folha.adicionais.length > 0;
    grade(f, inicio, temContinuacao ? fimItens : limite);
    if (temContinuacao) continuacao(f, folha.adicionais, fimItens);
    marcas(f, d, med);
    return { comandos: f.comandos, inicioItens: inicio, limiteItens: limite, fimItens };
  });
  return { paginas, folhas, avisos: [...new Set(avisos)] };
}

// ── PDF ─────────────────────────────────────────────────────────────────────

export function criaMedidor(fontes: Record<Fonte, PDFFont>): Medidor {
  const aceitos = new Set(fontes.R.getCharacterSet());
  return {
    largura: (s, fonte, tam) => fontes[fonte].widthOfTextAtSize(s, tam),
    limpa: (s) =>
      [...s.normalize('NFC').replace(/[\t\r\n ]/g, ' ')]
        .map((c) => (aceitos.has(c.codePointAt(0)!) ? c : '?'))
        .join(''),
  };
}

const PRETO = rgb(0, 0, 0);

function desenha(pagina: PDFPage, plano: PaginaPlano, fontes: Record<Fonte, PDFFont>, logo: PDFImage) {
  const H = A4.h;
  for (const c of plano.comandos) {
    if (c.t === 'texto') {
      pagina.drawText(c.texto, {
        x: c.x, y: H - c.y, size: c.tamanho, font: fontes[c.fonte],
        color: c.cor ? rgb(...c.cor) : PRETO, opacity: c.opacidade, rotate: c.rotacao ? degrees(c.rotacao) : undefined,
      });
    } else if (c.t === 'ret') {
      pagina.drawRectangle({ x: c.x, y: H - c.y - c.h, width: c.w, height: c.h, borderWidth: c.espessura, borderColor: PRETO });
    } else if (c.t === 'linha') {
      pagina.drawLine({
        start: { x: c.x1, y: H - c.y1 }, end: { x: c.x2, y: H - c.y2 }, thickness: c.espessura,
        color: c.cinza !== undefined ? rgb(c.cinza, c.cinza, c.cinza) : PRETO, dashArray: c.tracejado ? [3, 2] : undefined,
      });
    } else if (c.t === 'imagem') {
      pagina.drawImage(logo, { x: c.x, y: H - c.y - c.h, width: c.w, height: c.h });
    } else {
      let x = c.x;
      c.larguras.forEach((n, i) => {
        if (i % 2 === 0) pagina.drawRectangle({ x, y: H - c.y - c.h, width: n * c.modulo, height: c.h, color: PRETO });
        x += n * c.modulo;
      });
    }
  }
}

export type ResultadoDanfePdf =
  | { tipo: 'ok'; pdf: Uint8Array; folhas: number; avisos: string[] }
  | { tipo: 'invalido'; motivo: string };

/**
 * XML autorizado → PDF do DANFE. `cancelada` vem do documento gravado (o
 * nfeProc não traz o cancelamento). Nada é guardado: devolve os bytes.
 */
export async function geraDanfePdf(xml: string, opcoes: { cancelada?: boolean } = {}): Promise<ResultadoDanfePdf> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const fontes: Record<Fonte, PDFFont> = {
    R: await doc.embedFont(StandardFonts.Helvetica),
    B: await doc.embedFont(StandardFonts.HelveticaBold),
    M: await doc.embedFont(StandardFonts.Courier),
  };
  const med = criaMedidor(fontes);
  const layout = layoutDoPdf(med);
  const r = montaDanfe(xml, { cancelada: opcoes.cancelada, layout });
  if (r.tipo !== 'ok') return r;
  const plano = planejaDanfe(r.danfe, med, layout);
  const logo = await doc.embedPng(LOGO_PNG_BASE64);
  for (const p of plano.paginas) desenha(doc.addPage([A4.w, A4.h]), p, fontes, logo);
  const id = r.danfe.identificacao;
  doc.setTitle(`DANFE NF-e ${id.numero} série ${id.serie}`);
  return { tipo: 'ok', pdf: await doc.save(), folhas: plano.paginas.length, avisos: plano.avisos };
}
