// @vitest-environment node
//
// 6E.5 — PDF do DANFE: plano de desenho (cada campo do modelo impresso,
// nada fora da folha, itens dentro da área), código de barras da chave e o
// PDF em si (A4 retrato, nº de folhas, determinístico). Só XML FICTÍCIO.

import { describe, it, expect, beforeAll } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import {
  A4,
  criaMedidor,
  geraDanfePdf,
  layoutDoPdf,
  planejaDanfe,
  quebraPorLargura,
  type Comando,
  type Medidor,
  type PlanoDanfe,
} from '@/supabase/functions/_shared/danfe-pdf';
import { larguras128C, simbolosCode128C, PADROES_128, CodigoBarrasInvalido } from '@/supabase/functions/_shared/codigo-barras-128';
import { montaDanfe, MARCA_CANCELADA, type Danfe } from '@/supabase/functions/_shared/danfe-modelo';
import { SITE_EMITENTE } from '@/supabase/functions/_shared/danfe-identidade';
import { CHAVE_FICTICIA, nfeFicticia, type ItemFicticio, type OpcoesNfeFicticia } from '../helpers/danfe-xml';

let med: Medidor;
beforeAll(async () => {
  const doc = await PDFDocument.create();
  med = criaMedidor({
    R: await doc.embedFont(StandardFonts.Helvetica),
    B: await doc.embedFont(StandardFonts.HelveticaBold),
    M: await doc.embedFont(StandardFonts.Courier),
  });
});

function plano(o: OpcoesNfeFicticia = {}, cancelada = false): { d: Danfe; p: PlanoDanfe } {
  const layout = layoutDoPdf(med);
  const r = montaDanfe(nfeFicticia(o), { cancelada, layout });
  if (r.tipo !== 'ok') throw new Error(r.motivo);
  return { d: r.danfe, p: planejaDanfe(r.danfe, med, layout) };
}

const textos = (cmds: Comando[]) => cmds.flatMap((c) => (c.t === 'texto' ? [c.texto] : []));
const textoUnico = (cmds: Comando[]) => textos(cmds).join('\n');
const muitos = (n: number): ItemFicticio[] =>
  Array.from({ length: n }, (_, i) => ({
    codigo: String(i + 1).padStart(5, '0'),
    descricao: i % 7 === 0 ? `PRODUTO FICTICIO ${i + 1} COM DESCRICAO LONGA QUE OCUPA MAIS DE UMA LINHA NA COLUNA DO DANFE` : `PRODUTO FICTICIO ${i + 1}`,
    infAdProd: i % 11 === 0 ? 'LOTE FICTICIO 123 VALIDADE 12/2027' : undefined,
  }));

/**
 * Campos do modelo que NÃO são impressos de propósito (com o motivo):
 * códigos internos que viram outra coisa na folha, ou dado que o leiaute do
 * DANFE não pede.
 */
const NAO_IMPRESSOS = new Set([
  'identificacao.chave', // impressa formatada (chaveFormatada) e no código de barras
  'identificacao.codigoBarras', // é o próprio código de barras
  'identificacao.modelo', // o DANFE é por definição do modelo 55
  'identificacao.ambiente', // vira a marca SEM VALOR FISCAL
  'identificacao.tipoEmissao', // vira a marca de contingência
  'emitente.fantasia', // o DANFE de referência traz a razão social
  'destinatario.email', // não faz parte do leiaute
  'pagamentos.0.codigo', // impresso por extenso (forma)
  'pagamentos.0.indicador', // impresso como "(à vista)" / "(a prazo)"
  'transporte.modalidadeDescricao', // junto com o código: "1 - Por conta…"
]);

function camposDoModelo(d: Danfe): Array<[string, string]> {
  const lista: Array<[string, string]> = [];
  const varre = (v: unknown, caminho: string) => {
    if (typeof v === 'string') { if (v) lista.push([caminho, v]); }
    else if (Array.isArray(v)) v.forEach((x, i) => varre(x, `${caminho}.${i}`));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) varre(x, caminho ? `${caminho}.${k}` : k);
  };
  const { itens: _i, folhas: _f, adicionais: _a, situacao: _s, canhoto: _c, ...resto } = d;
  varre(resto, '');
  return lista.filter(([c]) => !NAO_IMPRESSOS.has(c));
}

describe('código de barras CODE-128C', () => {
  it('tabela: 103 símbolos de dados + 3 de início com 11 módulos; parada com 13', () => {
    expect(PADROES_128).toHaveLength(107);
    PADROES_128.forEach((p, i) => expect([...p].reduce((s, c) => s + Number(c), 0)).toBe(i === 106 ? 13 : 11));
    expect(new Set(PADROES_128).size).toBe(107);
  });

  it('chave de 44 dígitos: início C, 22 pares, verificador, parada', () => {
    const s = simbolosCode128C(CHAVE_FICTICIA);
    expect(s).toHaveLength(25);
    expect(s[0]).toBe(105);
    expect(s.slice(1, 23)).toEqual(CHAVE_FICTICIA.match(/\d{2}/g)!.map(Number));
    const soma = s.slice(1, 23).reduce((t, v, i) => t + v * (i + 1), 105);
    expect(s[23]).toBe(soma % 103);
    expect(s[24]).toBe(106);
    expect(larguras128C(CHAVE_FICTICIA).reduce((a, b) => a + b, 0)).toBe(24 * 11 + 13);
  });

  it('recusa quantidade ímpar ou não-dígito', () => {
    expect(() => simbolosCode128C('123')).toThrow(CodigoBarrasInvalido);
    expect(() => simbolosCode128C('12a4')).toThrow(CodigoBarrasInvalido);
  });
});

describe('plano — NF-e de 1 item com todos os grupos', () => {
  let d: Danfe;
  let p: PlanoDanfe;
  beforeAll(() => ({ d, p } = plano({ cobr: true, transporta: true, infAdFisco: 'INFORMACAO FICTICIA DO FISCO' })));

  it('uma folha, sem nenhum texto cortado', () => {
    expect(p.paginas).toHaveLength(1);
    expect(p.avisos).toEqual([]);
  });

  it('todo campo preenchido do modelo aparece impresso', () => {
    const tudo = textoUnico(p.paginas[0].comandos);
    const campos = camposDoModelo(d);
    expect(campos.length).toBeGreaterThan(50);
    for (const [campo, valor] of campos) {
      expect(tudo, `campo ${campo}`).toContain(valor);
    }
  });

  it('canhoto, item, dados adicionais e reservado ao fisco', () => {
    const tudo = textoUnico(p.paginas[0].comandos);
    expect(tudo).toContain(`Recebemos de ${d.canhoto.emitente}`);
    expect(tudo).toContain(`DESTINATÁRIO: ${d.canhoto.destinatario}`);
    const it = d.itens[0];
    for (const v of [it.codigo, it.descricao, it.ncm, it.cst, it.cfop, it.unidade, it.quantidade, it.valorUnitario, it.valorTotal]) {
      expect(textos(p.paginas[0].comandos)).toContain(v);
    }
    expect(p.folhas[0].adicionais.length).toBeGreaterThan(0);
    for (const l of [...p.folhas[0].adicionais, ...p.folhas[0].fisco]) expect(textos(p.paginas[0].comandos)).toContain(l);
  });

  it('identidade fixa: logomarca e site', () => {
    expect(p.paginas[0].comandos.filter((c) => c.t === 'imagem')).toHaveLength(1);
    expect(textos(p.paginas[0].comandos)).toContain(SITE_EMITENTE);
  });

  it('código de barras é o da chave, dentro do quadro e com zona de silêncio', () => {
    const b = p.paginas[0].comandos.find((c) => c.t === 'barras');
    expect(b && b.t === 'barras' && b.larguras).toEqual(larguras128C(CHAVE_FICTICIA));
    if (b?.t !== 'barras') return;
    const largura = b.larguras.reduce((s, v) => s + v, 0) * b.modulo;
    expect(b.modulo).toBeGreaterThanOrEqual(0.7); // ≈0,25 mm: legível por leitor comum
    expect(b.h).toBeGreaterThanOrEqual(30);
    expect(b.x).toBeGreaterThanOrEqual(15 + 232 + 100 + 10 * b.modulo - 0.01);
    expect(b.x + largura).toBeLessThanOrEqual(A4.w - 15 - 10 * b.modulo + 0.01);
  });

  it('nada sai da folha (exceto as marcas d\'água giradas)', () => {
    for (const c of p.paginas[0].comandos) {
      if (c.t === 'texto' && !c.rotacao) {
        expect(c.x).toBeGreaterThanOrEqual(15 - 0.01);
        expect(c.x + c.largura).toBeLessThanOrEqual(A4.w - 15 + 0.01);
        expect(c.y).toBeLessThanOrEqual(A4.h - 15);
      }
      if (c.t === 'ret') expect(c.y + c.h).toBeLessThanOrEqual(A4.h - 15 + 0.01);
    }
  });
});

describe('plano — várias folhas', () => {
  it('250 itens: cada item na folha que a paginação mandou, nenhum passa do limite', () => {
    const { d, p } = plano({ itens: muitos(250) });
    expect(p.paginas.length).toBe(p.folhas.length);
    expect(p.paginas.length).toBeGreaterThan(1);
    expect(p.folhas.flatMap((f) => f.itens)).toEqual(d.itens);
    p.paginas.forEach((pg, i) => {
      const ts = textos(pg.comandos);
      expect(ts).toContain(`FOLHA ${i + 1} / ${p.paginas.length}`);
      expect(pg.fimItens).toBeLessThanOrEqual(pg.limiteItens + 0.01);
      for (const it of p.folhas[i].itens) {
        expect(ts).toContain(it.codigo);
        for (const l of it.descricaoLinhas) expect(ts).toContain(l);
      }
      // Cabeçalho (emitente, chave, protocolo, código de barras) em toda folha.
      expect(ts).toContain(d.identificacao.chaveFormatada);
      expect(pg.comandos.some((c) => c.t === 'barras')).toBe(true);
      expect(pg.comandos.some((c) => c.t === 'imagem')).toBe(true);
    });
    // Canhoto e quadros de destinatário só na folha 1.
    expect(textos(p.paginas[0].comandos)).toContain('DESTINATÁRIO / REMETENTE');
    expect(textos(p.paginas[1].comandos)).not.toContain('DESTINATÁRIO / REMETENTE');
    expect(p.avisos).toEqual([]);
  });

  it('folha cheia: o próximo item não caberia nela', () => {
    const { p } = plano({ itens: muitos(250) });
    for (let i = 0; i < p.paginas.length - 1; i++) {
      const pg = p.paginas[i];
      const proximo = p.folhas[i + 1].itens[0];
      const linhas = Math.max(proximo.descricaoLinhas.length, proximo.codigoLinhas.length);
      expect(pg.fimItens + linhas * 7.6).toBeGreaterThan(pg.limiteItens);
    }
  });

  it('dados adicionais longos: continuação impressa na folha seguinte, sem perder linha', () => {
    const texto = Array.from({ length: 40 }, (_, i) => `OBSERVACAO FICTICIA NUMERO ${i + 1}.`).join(' ');
    const { p } = plano({ infCpl: texto });
    expect(p.paginas).toHaveLength(2);
    const impresso = p.folhas.flatMap((f) => f.adicionais).join(' ');
    expect(impresso).toBe(texto);
    expect(textos(p.paginas[1].comandos)).toContain('DADOS ADICIONAIS (CONTINUAÇÃO)');
    // Folha só de continuação: sem tabela de itens vazia.
    expect(textos(p.paginas[1].comandos)).not.toContain('DADOS DOS PRODUTOS / SERVIÇOS');
  });
});

describe('plano — marcas', () => {
  const marcas = (p: PlanoDanfe) => p.paginas[0].comandos.flatMap((c) => (c.t === 'texto' && c.opacidade !== undefined ? [c.texto] : []));

  it('homologação: SEM VALOR FISCAL em toda folha', () => {
    const { p } = plano({ itens: muitos(60) });
    for (const pg of p.paginas) expect(textos(pg.comandos)).toContain('SEM VALOR FISCAL');
  });

  it('produção: nenhuma marca', () => {
    expect(marcas(plano({ tpAmb: '1' }).p)).toEqual([]);
  });

  it('cancelada: marca NF-e CANCELADA', () => {
    expect(marcas(plano({}, true).p)).toContain(MARCA_CANCELADA);
    expect(marcas(plano({ tpAmb: '1' }, true).p)).toEqual([MARCA_CANCELADA]);
  });
});

describe('texto que a fonte não tem', () => {
  it('vira "?" em vez de quebrar o PDF', () => {
    const { d, p } = plano({ itens: [{ descricao: 'PRODUTO Ω FICTICIO 😀' }] });
    expect(d.itens[0].descricao).toBe('PRODUTO Ω FICTICIO 😀'); // o modelo guarda como veio
    expect(textos(p.paginas[0].comandos)).toContain('PRODUTO ? FICTICIO ?');
  });

  it('quebraPorLargura respeita a largura medida', () => {
    const linhas = quebraPorLargura('PALAVRA '.repeat(30).trim(), 100, (s) => med.largura(s, 'R', 6));
    for (const l of linhas) expect(med.largura(l, 'R', 6)).toBeLessThanOrEqual(100);
    expect(linhas.join(' ')).toBe('PALAVRA '.repeat(30).trim());
  });
});

describe('PDF', () => {
  it('A4 retrato, uma página por folha, título com número e série', async () => {
    const r = await geraDanfePdf(nfeFicticia({ itens: muitos(250) }));
    if (r.tipo !== 'ok') throw new Error(r.motivo);
    const doc = await PDFDocument.load(r.pdf);
    expect(doc.getPageCount()).toBe(r.folhas);
    for (const pg of doc.getPages()) {
      expect(pg.getWidth()).toBeCloseTo(A4.w, 1);
      expect(pg.getHeight()).toBeCloseTo(A4.h, 1);
    }
    expect(doc.getTitle()).toBe('DANFE NF-e 000.000.109 série 3');
    expect(new TextDecoder('latin1').decode(r.pdf.slice(0, 5))).toBe('%PDF-');
  });

  it('determinístico: mesmo XML → mesmos bytes', async () => {
    const a = await geraDanfePdf(nfeFicticia());
    const b = await geraDanfePdf(nfeFicticia());
    if (a.tipo !== 'ok' || b.tipo !== 'ok') throw new Error('esperado ok');
    expect(Buffer.from(a.pdf).equals(Buffer.from(b.pdf))).toBe(true);
  });

  it('cancelada muda o PDF; XML inválido não gera PDF', async () => {
    const a = await geraDanfePdf(nfeFicticia());
    const c = await geraDanfePdf(nfeFicticia(), { cancelada: true });
    if (a.tipo !== 'ok' || c.tipo !== 'ok') throw new Error('esperado ok');
    expect(Buffer.from(a.pdf).equals(Buffer.from(c.pdf))).toBe(false);
    expect(await geraDanfePdf(nfeFicticia({ semProtocolo: true }))).toMatchObject({ tipo: 'invalido' });
    expect(await geraDanfePdf('<nfeProc>')).toMatchObject({ tipo: 'invalido' });
  });

  it('990 itens (máximo da NF-e) gera sem aviso', async () => {
    const r = await geraDanfePdf(nfeFicticia({ itens: muitos(990) }));
    expect(r).toMatchObject({ tipo: 'ok', avisos: [] });
  });
});
