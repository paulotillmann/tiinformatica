// Cliente SMTP mínimo para a entrega da NF-e por e-mail (Etapa 8).
//
// Envia UMA mensagem já montada (email-mime.ts) por SMTP com TLS implícito
// (Hostinger: smtp.hostinger.com:465). Puro: a conexão vem de fora
// (`conectar`), então o Vitest testa o protocolo contra um servidor falso
// local e a Edge liga Deno.connectTls. Nunca repete o envio sozinho.
//
// Resultado:
//   enviado   o servidor aceitou a mensagem (250 depois do DATA);
//   recusado  é certo que a mensagem NÃO foi aceita (falha de conexão,
//             autenticação, remetente/destinatário recusado, ou 4xx/5xx em
//             resposta ao conteúdo);
//   incerto   o conteúdo foi transmitido e a resposta final não chegou
//             (timeout/conexão caiu): pode ter sido entregue.
//
// Logs e mensagens nunca levam a senha nem o conteúdo da mensagem.

export interface ConexaoSmtp {
  read(buffer: Uint8Array): Promise<number | null>;
  write(dados: Uint8Array): Promise<number>;
  close(): void;
}

export interface ConfigSmtp {
  conectar: () => Promise<ConexaoSmtp>;
  usuario: string;
  senha: string;
  /** Nome no EHLO (domínio do remetente). */
  heloNome: string;
  timeoutMs: number;
}

export interface EnvelopeSmtp {
  de: string;
  /** Todos os destinatários do envelope (para + cópias ocultas). */
  para: string[];
  /** Mensagem MIME completa, com CRLF. */
  dados: string;
}

export type EtapaSmtp = 'conexao' | 'saudacao' | 'ehlo' | 'autenticacao' | 'remetente' | 'destinatario' | 'dados' | 'conteudo';

export type ResultadoSmtp =
  | { tipo: 'enviado'; resposta: string }
  | { tipo: 'recusado'; etapa: EtapaSmtp; codigo: number | null; mensagem: string }
  | { tipo: 'incerto'; etapa: EtapaSmtp; mensagem: string };

export const TIMEOUT_SMTP_MS = 30_000;

const enc = new TextEncoder();
const dec = new TextDecoder();

class FalhaSmtp extends Error {
  constructor(readonly etapa: EtapaSmtp, readonly codigo: number | null, mensagem: string, readonly semResposta = false) {
    super(mensagem);
  }
}

/** Resposta do servidor sem nada que pareça credencial; cortada. */
export function limpaResposta(t: string, segredos: string[] = []): string {
  let s = t;
  for (const x of segredos) if (x) s = s.split(x).join('[redacted]');
  return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

/** Pontos no início de linha são duplicados (RFC 5321 §4.5.2); termina em CRLF. */
export function dotStuff(dados: string): string {
  const normal = dados.replace(/\r?\n/g, '\r\n');
  const comFim = normal.endsWith('\r\n') ? normal : `${normal}\r\n`;
  return comFim.replace(/^\./gm, '..');
}

const b64 = (s: string) => {
  const bytes = enc.encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};

export async function enviarSmtp(cfg: ConfigSmtp, env: EnvelopeSmtp): Promise<ResultadoSmtp> {
  const segredos = [cfg.senha, b64(cfg.senha)];
  let conexao: ConexaoSmtp | null = null;
  let pendente = '';
  let dadosEnviados = false;

  const comPrazo = <T>(p: Promise<T>, etapa: EtapaSmtp): Promise<T> =>
    new Promise<T>((ok, falha) => {
      const t = setTimeout(() => falha(new FalhaSmtp(etapa, null, `Sem resposta do servidor de e-mail em ${cfg.timeoutMs} ms.`, true)), cfg.timeoutMs);
      p.then((v) => { clearTimeout(t); ok(v); }, (e) => { clearTimeout(t); falha(e); });
    });

  /** Lê uma resposta completa (multilinha "250-..." até "250 ..."). */
  async function resposta(etapa: EtapaSmtp): Promise<{ codigo: number; texto: string }> {
    const linhas: string[] = [];
    for (;;) {
      let fim = pendente.indexOf('\r\n');
      while (fim === -1) {
        const buf = new Uint8Array(4096);
        const n = await comPrazo(conexao!.read(buf), etapa);
        if (n === null) throw new FalhaSmtp(etapa, null, 'O servidor de e-mail encerrou a conexão.', true);
        pendente += dec.decode(buf.subarray(0, n));
        if (pendente.length > 64_000) throw new FalhaSmtp(etapa, null, 'Resposta do servidor de e-mail grande demais.');
        fim = pendente.indexOf('\r\n');
      }
      const linha = pendente.slice(0, fim);
      pendente = pendente.slice(fim + 2);
      linhas.push(linha);
      const m = /^(\d{3})([ -])/.exec(linha);
      if (!m) throw new FalhaSmtp(etapa, null, 'Resposta do servidor de e-mail fora do protocolo.');
      if (m[2] === ' ') return { codigo: Number(m[1]), texto: limpaResposta(linhas.join(' '), segredos) };
    }
  }

  async function envia(texto: string, etapa: EtapaSmtp) {
    const bytes = enc.encode(texto);
    let feito = 0;
    while (feito < bytes.length) feito += await comPrazo(conexao!.write(bytes.subarray(feito)), etapa);
  }

  async function comando(texto: string, etapa: EtapaSmtp, esperado: number[]) {
    await envia(`${texto}\r\n`, etapa);
    const r = await resposta(etapa);
    if (!esperado.includes(r.codigo)) throw new FalhaSmtp(etapa, r.codigo, r.texto);
    return r;
  }

  try {
    try {
      conexao = await comPrazo(cfg.conectar(), 'conexao');
    } catch (e) {
      if (e instanceof FalhaSmtp) throw new FalhaSmtp('conexao', null, e.message);
      throw new FalhaSmtp('conexao', null, 'Não foi possível conectar ao servidor de e-mail.');
    }
    const ola = await resposta('saudacao');
    if (ola.codigo !== 220) throw new FalhaSmtp('saudacao', ola.codigo, ola.texto);
    await comando(`EHLO ${cfg.heloNome}`, 'ehlo', [250]);
    await comando('AUTH LOGIN', 'autenticacao', [334]);
    await comando(b64(cfg.usuario), 'autenticacao', [334]);
    await comando(b64(cfg.senha), 'autenticacao', [235]);
    await comando(`MAIL FROM:<${env.de}>`, 'remetente', [250]);
    for (const p of env.para) await comando(`RCPT TO:<${p}>`, 'destinatario', [250, 251]);
    await comando('DATA', 'dados', [354]);
    dadosEnviados = true;
    await envia(`${dotStuff(env.dados)}.\r\n`, 'conteudo');
    const final = await resposta('conteudo');
    if (final.codigo !== 250) throw new FalhaSmtp('conteudo', final.codigo, final.texto);
    try {
      await envia('QUIT\r\n', 'conteudo');
    } catch {
      // a mensagem já foi aceita
    }
    return { tipo: 'enviado', resposta: final.texto };
  } catch (e) {
    const f = e instanceof FalhaSmtp ? e : new FalhaSmtp(dadosEnviados ? 'conteudo' : 'conexao', null, 'Falha de comunicação com o servidor de e-mail.', true);
    // Conteúdo transmitido e nenhuma resposta: pode ter sido aceito.
    if (dadosEnviados && f.etapa === 'conteudo' && f.semResposta) return { tipo: 'incerto', etapa: f.etapa, mensagem: f.message };
    return { tipo: 'recusado', etapa: f.etapa, codigo: f.codigo, mensagem: limpaResposta(f.message, segredos) };
  } finally {
    try { conexao?.close(); } catch { /* já fechada */ }
  }
}
