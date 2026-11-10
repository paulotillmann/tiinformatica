// Servidor SMTP FALSO em 127.0.0.1 (porta aleatória), sem TLS, para os
// testes da entrega por e-mail (Etapa 8). Fala o suficiente do protocolo:
// saudação, EHLO, AUTH LOGIN, MAIL FROM, RCPT TO, DATA, QUIT. Cada mensagem
// aceita entra em `mensagens` (envelope + conteúdo); nada sai da máquina.
//
// Cenários: normal | auth_recusada | rcpt_recusado | dados_recusados |
// sem_resposta_final (recebe o conteúdo e não responde: envio incerto).

import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { ConexaoSmtp } from '@/supabase/functions/_shared/smtp';

export type CenarioSmtp = 'normal' | 'auth_recusada' | 'rcpt_recusado' | 'dados_recusados' | 'sem_resposta_final';

export interface MensagemRecebida { de: string; para: string[]; dados: string; usuario: string; senha: string }

export interface SmtpFalso {
  porta: number;
  cenario: CenarioSmtp;
  mensagens: MensagemRecebida[];
  /** Conexões recebidas (inclusive as que não chegaram a enviar). */
  conexoes: number;
  reinicia(cenario?: CenarioSmtp): void;
  encerrar(): Promise<void>;
}

const b64d = (s: string) => Buffer.from(s, 'base64').toString('utf8');

export async function iniciarSmtpFalso(credenciais: { usuario: string; senha: string }): Promise<SmtpFalso> {
  const sockets = new Set<Socket>();
  const smtp: SmtpFalso = {
    porta: 0, cenario: 'normal', mensagens: [], conexoes: 0,
    reinicia(cenario = 'normal') { smtp.cenario = cenario; smtp.mensagens.length = 0; smtp.conexoes = 0; },
    encerrar: async () => {},
  };

  const server: Server = createServer((s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
    s.on('error', () => s.destroy());
    smtp.conexoes++;
    const responde = (l: string) => s.write(`${l}\r\n`);
    let buffer = '';
    let estado: 'cmd' | 'usuario' | 'senha' | 'dados' = 'cmd';
    let usuario = '';
    let senha = '';
    let de = '';
    let para: string[] = [];
    let dados = '';
    responde('220 smtp-falso.local ESMTP');

    s.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        if (estado === 'dados') {
          const fim = buffer.indexOf('\r\n.\r\n');
          if (fim === -1) return;
          dados = buffer.slice(0, fim + 2).replace(/^\.\./gm, '.');
          buffer = buffer.slice(fim + 5);
          estado = 'cmd';
          if (smtp.cenario === 'sem_resposta_final') { smtp.mensagens.push({ de, para, dados, usuario, senha }); continue; }
          if (smtp.cenario === 'dados_recusados') { responde('554 5.7.1 Mensagem recusada pelo filtro'); continue; }
          smtp.mensagens.push({ de, para, dados, usuario, senha });
          responde('250 2.0.0 Ok: queued as FALSO123');
          continue;
        }
        const i = buffer.indexOf('\r\n');
        if (i === -1) return;
        const linha = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        if (estado === 'usuario') { usuario = b64d(linha); estado = 'senha'; responde('334 UGFzc3dvcmQ6'); continue; }
        if (estado === 'senha') {
          senha = b64d(linha);
          estado = 'cmd';
          const ok = smtp.cenario !== 'auth_recusada' && usuario === credenciais.usuario && senha === credenciais.senha;
          responde(ok ? '235 2.7.0 Authentication successful' : '535 5.7.8 Error: authentication failed');
          continue;
        }
        const cmd = linha.toUpperCase();
        if (cmd.startsWith('EHLO')) { s.write('250-smtp-falso.local\r\n250-AUTH LOGIN PLAIN\r\n250 8BITMIME\r\n'); continue; }
        if (cmd === 'AUTH LOGIN') { estado = 'usuario'; responde('334 VXNlcm5hbWU6'); continue; }
        if (cmd.startsWith('MAIL FROM:')) { de = linha.slice(10).replace(/[<>]/g, ''); para = []; responde('250 2.1.0 Ok'); continue; }
        if (cmd.startsWith('RCPT TO:')) {
          if (smtp.cenario === 'rcpt_recusado') { responde('550 5.1.1 Recipient address rejected'); continue; }
          para.push(linha.slice(8).replace(/[<>]/g, ''));
          responde('250 2.1.5 Ok');
          continue;
        }
        if (cmd === 'DATA') { estado = 'dados'; responde('354 End data with <CR><LF>.<CR><LF>'); continue; }
        if (cmd === 'QUIT') { responde('221 2.0.0 Bye'); s.end(); continue; }
        responde('502 5.5.2 Error: command not recognized');
      }
    });
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  smtp.porta = (server.address() as AddressInfo).port;
  smtp.encerrar = () => new Promise<void>((r) => {
    for (const s of sockets) s.destroy();
    server.close(() => r());
  });
  return smtp;
}

/** Conexão TCP do Node no formato que _shared/smtp.ts espera (testes no Vitest). */
export function conectarNode(porta: number): () => Promise<ConexaoSmtp> {
  return async () => {
    const { connect } = await import('node:net');
    const s = connect(porta, '127.0.0.1');
    await new Promise<void>((ok, falha) => { s.once('connect', () => ok()); s.once('error', falha); });
    const fila: Buffer[] = [];
    let fechado = false;
    let espera: (() => void) | null = null;
    s.on('data', (d: Buffer) => { fila.push(d); espera?.(); });
    s.on('close', () => { fechado = true; espera?.(); });
    s.on('error', () => { fechado = true; espera?.(); });
    return {
      async read(buf: Uint8Array) {
        while (fila.length === 0 && !fechado) await new Promise<void>((r) => { espera = r; });
        espera = null;
        if (fila.length === 0) return null;
        const d = fila.shift()!;
        const n = Math.min(d.length, buf.length);
        buf.set(d.subarray(0, n));
        if (n < d.length) fila.unshift(d.subarray(n));
        return n;
      },
      async write(dados: Uint8Array) {
        await new Promise<void>((ok, falha) => s.write(dados, (e) => (e ? falha(e) : ok())));
        return dados.length;
      },
      close() { s.destroy(); },
    };
  };
}
