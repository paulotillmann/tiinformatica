// Leitor de XML mínimo e estrito para o XML autorizado da NF-e (nfeProc).
//
// Puro, sem Deno e sem dependência: roda igual na Edge e no Vitest. Cobre o
// que um nfeProc usa — elementos, atributos, texto, CDATA, comentários e as
// entidades predefinidas/numéricas. Recusa DOCTYPE e ENTITY (sem DTD não há
// expansão de entidade externa nem "bilhão de risadas") e qualquer XML mal
// formado: na dúvida, falha — nunca devolve uma árvore parcial.
//
// Prefixos de namespace são descartados no nome (`nfe:infNFe` → `infNFe`); o
// XML original não é alterado, só lido.

export interface NoXml {
  nome: string;
  atributos: Record<string, string>;
  filhos: NoXml[];
  /** Texto direto do elemento (concatenado, sem o dos filhos). */
  texto: string;
}

export class XmlInvalido extends Error {}

const LIMITE_PADRAO = 5_000_000;
const ENTIDADES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const NOME = /^[A-Za-z_][\w.:-]*$/;

function decodifica(t: string): string {
  // Confere no texto ORIGINAL: depois de decodificar, "&amp;" vira "&" legítimo.
  if (/&(?![^;&\s]{1,10};)/.test(t)) throw new XmlInvalido('"&" solto no texto');
  return t.replace(/&([^;&\s]{1,10});/g, (_, ent: string) => {
    if (ent[0] === '#') {
      const cp = ent[1] === 'x' || ent[1] === 'X' ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      if (!Number.isInteger(cp) || cp <= 0 || cp > 0x10ffff) throw new XmlInvalido('referência de caractere inválida');
      return String.fromCodePoint(cp);
    }
    const v = ENTIDADES[ent];
    if (v === undefined) throw new XmlInvalido(`entidade desconhecida: ${ent}`);
    return v;
  });
}

const local = (nome: string) => nome.slice(nome.indexOf(':') + 1);

export function leXml(entrada: string, limite = LIMITE_PADRAO): NoXml {
  if (typeof entrada !== 'string') throw new XmlInvalido('entrada não é texto');
  if (entrada.length > limite) throw new XmlInvalido('XML grande demais');
  const s = entrada.replace(/^﻿/, '');
  let i = 0;
  let raiz: NoXml | null = null;
  const pilha: NoXml[] = [];

  while (i < s.length) {
    const lt = s.indexOf('<', i);
    const textoAte = lt === -1 ? s.length : lt;
    if (textoAte > i) {
      const trecho = s.slice(i, textoAte);
      if (pilha.length) pilha[pilha.length - 1].texto += decodifica(trecho);
      else if (trecho.trim()) throw new XmlInvalido('texto fora do elemento raiz');
    }
    if (lt === -1) break;
    i = lt;

    if (s.startsWith('<?', i)) {
      const fim = s.indexOf('?>', i);
      if (fim === -1) throw new XmlInvalido('instrução de processamento sem fim');
      i = fim + 2;
    } else if (s.startsWith('<!--', i)) {
      const fim = s.indexOf('-->', i + 4);
      if (fim === -1) throw new XmlInvalido('comentário sem fim');
      i = fim + 3;
    } else if (s.startsWith('<![CDATA[', i)) {
      const fim = s.indexOf(']]>', i + 9);
      if (fim === -1 || !pilha.length) throw new XmlInvalido('CDATA inválido');
      pilha[pilha.length - 1].texto += s.slice(i + 9, fim);
      i = fim + 3;
    } else if (s.startsWith('<!', i)) {
      // DOCTYPE, ENTITY, ELEMENT...: um nfeProc nunca traz; recusar fecha XXE.
      throw new XmlInvalido('declaração DTD não é aceita');
    } else if (s.startsWith('</', i)) {
      const fim = s.indexOf('>', i);
      if (fim === -1) throw new XmlInvalido('tag de fechamento sem fim');
      const nome = s.slice(i + 2, fim).trim();
      const aberto = pilha.pop();
      if (!aberto || aberto.nome !== local(nome)) throw new XmlInvalido(`fechamento inesperado: ${nome}`);
      i = fim + 1;
    } else {
      // Tag de abertura: acha o ">" respeitando aspas dos atributos.
      let j = i + 1;
      let aspas: string | null = null;
      for (; j < s.length; j++) {
        const c = s[j];
        if (aspas) { if (c === aspas) aspas = null; } else if (c === '"' || c === "'") aspas = c;
        else if (c === '>') break;
      }
      if (j >= s.length) throw new XmlInvalido('tag sem fim');
      let corpo = s.slice(i + 1, j);
      const vazio = corpo.endsWith('/');
      if (vazio) corpo = corpo.slice(0, -1);
      const m = /^([^\s/>]+)/.exec(corpo);
      if (!m || !NOME.test(m[1])) throw new XmlInvalido('nome de elemento inválido');
      const no: NoXml = { nome: local(m[1]), atributos: {}, filhos: [], texto: '' };
      const resto = corpo.slice(m[1].length);
      const attr = /\s+([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
      let consumido = 0;
      let a: RegExpExecArray | null;
      while ((a = attr.exec(resto))) {
        if (a.index !== consumido) throw new XmlInvalido('atributo mal formado');
        if (!NOME.test(a[1])) throw new XmlInvalido('nome de atributo inválido');
        const chave = a[1].startsWith('xmlns') ? a[1] : local(a[1]);
        if (chave in no.atributos) throw new XmlInvalido('atributo repetido');
        no.atributos[chave] = decodifica(a[3] ?? a[4] ?? '');
        consumido = attr.lastIndex;
      }
      if (resto.slice(consumido).trim()) throw new XmlInvalido('atributo mal formado');

      if (pilha.length) pilha[pilha.length - 1].filhos.push(no);
      else if (raiz) throw new XmlInvalido('mais de um elemento raiz');
      else raiz = no;
      if (!vazio) pilha.push(no);
      i = j + 1;
    }
  }
  if (pilha.length) throw new XmlInvalido(`elemento não fechado: ${pilha[pilha.length - 1].nome}`);
  if (!raiz) throw new XmlInvalido('sem elemento raiz');
  return raiz;
}

/** Primeiro descendente pelo caminho de nomes (filhos diretos, em ordem). */
export function filho(no: NoXml | null | undefined, ...caminho: string[]): NoXml | null {
  let atual: NoXml | null | undefined = no;
  for (const nome of caminho) {
    atual = atual?.filhos.find((f) => f.nome === nome);
    if (!atual) return null;
  }
  return atual ?? null;
}

/** Todos os filhos diretos com o nome dado. */
export function filhos(no: NoXml | null | undefined, nome: string): NoXml[] {
  return no ? no.filhos.filter((f) => f.nome === nome) : [];
}

/** Texto (aparado) do descendente pelo caminho; null se não existir ou vazio. */
export function texto(no: NoXml | null | undefined, ...caminho: string[]): string | null {
  const alvo = caminho.length ? filho(no, ...caminho) : no ?? null;
  const t = alvo?.texto.trim();
  return t ? t : null;
}
