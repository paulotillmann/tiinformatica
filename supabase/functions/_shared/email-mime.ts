// Montagem da mensagem de e-mail (MIME) da entrega da NF-e (Etapa 8).
//
// Puro: o Vitest confere cabeçalhos, partes e anexos. Estrutura:
//   multipart/mixed
//     multipart/alternative (text/plain + text/html, UTF-8, base64)
//     anexos (base64, quebrados em 76 colunas)
// Cópia oculta (Bcc) NUNCA vai nos cabeçalhos — só no envelope SMTP.
// Cabeçalhos com acento usam RFC 2047 (=?UTF-8?B?...?=). Nenhum valor vindo
// de fora entra num cabeçalho com quebra de linha (injeção de cabeçalho).

export interface AnexoEmail {
  nome: string;
  tipo: string;
  conteudo: Uint8Array;
}

export interface MensagemEmail {
  de: { email: string; nome: string };
  para: string;
  responderPara?: string | null;
  assunto: string;
  texto: string;
  html: string;
  anexos: AnexoEmail[];
  /** Sem os sinais < >; ex.: "uuid@tiinformatica.net". */
  messageId: string;
  data: Date;
}

const enc = new TextEncoder();

/** E-mail normalizado (minúsculas, sem espaços) ou null se inválido. */
export function validaEmail(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const e = v.trim().toLowerCase();
  if (e.length < 6 || e.length > 254 || /[\s<>,;:"'\\()[\]]/.test(e)) return null;
  return /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(e) ? e : null;
}

export function base64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

const quebra76 = (s: string) => s.replace(/.{1,76}/g, (l) => `${l}\r\n`);

/** Sem CR/LF nem controles: um valor de cabeçalho nunca vira dois. */
const semQuebra = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();

/** RFC 2047 quando há caracteres fora do ASCII imprimível. */
export function codificaCabecalho(s: string): string {
  const limpo = semQuebra(s);
  if (/^[\x20-\x7e]*$/.test(limpo)) return limpo;
  return `=?UTF-8?B?${base64(enc.encode(limpo))}?=`;
}

/** "Nome" <email>, com o nome codificado se preciso. */
function endereco(email: string, nome?: string): string {
  if (!nome) return `<${email}>`;
  const n = codificaCabecalho(nome);
  return n.startsWith('=?') ? `${n} <${email}>` : `"${n.replace(/["\\]/g, '')}" <${email}>`;
}

const DIAS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MESES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n: number) => String(n).padStart(2, '0');

/** Data RFC 5322 em UTC: "Tue, 10 Nov 2026 12:00:00 +0000". */
export function dataRfc5322(d: Date): string {
  return `${DIAS[d.getUTCDay()]}, ${p2(d.getUTCDate())} ${MESES[d.getUTCMonth()]} ${d.getUTCFullYear()} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())} +0000`;
}

/** Nome de arquivo seguro para o cabeçalho: só ASCII (os nossos são chave + tipo). */
const nomeArquivo = (n: string) => semQuebra(n).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'anexo';

export function montaMime(m: MensagemEmail, fronteira = crypto.randomUUID().replace(/-/g, '')): string {
  const de = validaEmail(m.de.email);
  const para = validaEmail(m.para);
  if (!de || !para) throw new Error('Endereço de e-mail inválido.');
  const resp = m.responderPara ? validaEmail(m.responderPara) : null;
  const mista = `mista_${fronteira}`;
  const alternativa = `alt_${fronteira}`;

  const cab = [
    `From: ${endereco(de, m.de.nome)}`,
    `To: <${para}>`,
    ...(resp ? [`Reply-To: <${resp}>`] : []),
    `Subject: ${codificaCabecalho(m.assunto)}`,
    `Date: ${dataRfc5322(m.data)}`,
    `Message-ID: <${semQuebra(m.messageId).replace(/[<>\s]/g, '')}>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${mista}"`,
  ];

  const partes: string[] = [
    `--${mista}`,
    `Content-Type: multipart/alternative; boundary="${alternativa}"`,
    '',
    `--${alternativa}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    quebra76(base64(enc.encode(m.texto))),
    `--${alternativa}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    quebra76(base64(enc.encode(m.html))),
    `--${alternativa}--`,
    '',
  ];
  for (const a of m.anexos) {
    const nome = nomeArquivo(a.nome);
    partes.push(
      `--${mista}`,
      `Content-Type: ${semQuebra(a.tipo)}; name="${nome}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${nome}"`,
      '',
      quebra76(base64(a.conteudo)),
    );
  }
  partes.push(`--${mista}--`, '');
  return `${cab.join('\r\n')}\r\n\r\n${partes.join('\r\n')}`;
}
