// @vitest-environment node
//
// Etapa 8 — peças puras da entrega por e-mail: montagem MIME, protocolo SMTP
// (contra um servidor SMTP falso em 127.0.0.1) e as regras de envio.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { codificaCabecalho, dataRfc5322, montaMime, validaEmail } from '@/supabase/functions/_shared/email-mime';
import { dotStuff, enviarSmtp, type ConfigSmtp } from '@/supabase/functions/_shared/smtp';
import {
  ESPERA_REENVIO_MS,
  conteudoEmail,
  emailAutomaticoHabilitado,
  jaEnviadoAutomatico,
  lePedidoEmailAutomatico,
  lePedidoEmail,
  mascaraEmail,
  planoEmail,
  recusaEnvioRepetido,
} from '@/supabase/functions/_shared/nfe-email';
import { conectarNode, iniciarSmtpFalso, type SmtpFalso } from '../helpers/smtp-falso';
import { disparaEmailAutomatico, pedeEmailAutomatico } from '@/supabase/functions/_shared/email-automatico';

const USUARIO = 'financeiro@tiinformatica.net';
const SENHA = 'senha-de-teste-Ç-123';

const mensagem = (extra: Partial<Parameters<typeof montaMime>[0]> = {}) => ({
  de: { email: USUARIO, nome: 'TI Informática' },
  para: 'cliente@exemplo.com.br',
  responderPara: USUARIO,
  assunto: 'NF-e nº 116, série 1 — TI Informática',
  texto: 'Olá,\nSegue a NF-e.',
  html: '<div>Olá</div>',
  anexos: [{ nome: 'DANFE-123.pdf', tipo: 'application/pdf', conteudo: new Uint8Array(200).fill(65) }],
  messageId: 'abc@tiinformatica.net',
  data: new Date('2026-11-10T12:00:00Z'),
  ...extra,
});

describe('MIME', () => {
  it('validaEmail: normaliza e recusa o que não é e-mail (inclusive tentativa de injeção)', () => {
    expect(validaEmail('  Fulano@Gmail.COM ')).toBe('fulano@gmail.com');
    for (const ruim of ['', 'sem-arroba', 'a@b', 'x@y.c', 'a b@c.com', 'a@c.com\r\nBcc: x@y.com', 'a@c.com,b@d.com', '<a@b.com>', null, 1]) {
      expect(validaEmail(ruim), String(ruim)).toBeNull();
    }
  });

  it('cabeçalhos: From/To/Reply-To/Subject UTF-8 (RFC 2047), Date RFC 5322, sem Bcc', () => {
    const mime = montaMime(mensagem(), 'FRONTEIRA');
    const cab = mime.split('\r\n\r\n')[0];
    expect(cab).toContain(`From: =?UTF-8?B?`);
    expect(cab).toContain(`<${USUARIO}>`);
    expect(cab).toContain('To: <cliente@exemplo.com.br>');
    expect(cab).toContain(`Reply-To: <${USUARIO}>`);
    expect(cab).toMatch(/^Subject: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/m);
    expect(cab).toContain('Date: Tue, 10 Nov 2026 12:00:00 +0000');
    expect(cab).toContain('Message-ID: <abc@tiinformatica.net>');
    expect(cab).not.toMatch(/^Bcc:/im);
    expect(dataRfc5322(new Date('2026-01-05T03:04:05Z'))).toBe('Mon, 05 Jan 2026 03:04:05 +0000');
  });

  it('assunto com quebra de linha não vira cabeçalho novo', () => {
    expect(codificaCabecalho('Oi\r\nBcc: ladrao@x.com')).not.toMatch(/[\r\n]/);
    const mime = montaMime(mensagem({ assunto: 'Oi\r\nBcc: ladrao@x.com' }));
    expect(mime.split('\r\n\r\n')[0]).not.toMatch(/^Bcc:/im);
  });

  it('corpo texto + html e anexo em base64 com linhas de até 76 colunas; o conteúdo volta igual', () => {
    const conteudo = new Uint8Array(500).map((_, i) => i % 256);
    const mime = montaMime(mensagem({ anexos: [{ nome: 'NFe.xml', tipo: 'application/xml', conteudo }] }), 'F');
    expect(mime).toContain('Content-Type: multipart/mixed; boundary="mista_F"');
    expect(mime).toContain('Content-Type: text/plain; charset=UTF-8');
    expect(mime).toContain('Content-Type: text/html; charset=UTF-8');
    expect(mime).toContain('Content-Disposition: attachment; filename="NFe.xml"');
    const parte = mime.split('filename="NFe.xml"\r\n\r\n')[1].split('\r\n--mista_F--')[0];
    for (const l of parte.trim().split('\r\n')) expect(l.length).toBeLessThanOrEqual(76);
    expect(new Uint8Array(Buffer.from(parte.replace(/\s/g, ''), 'base64'))).toEqual(conteudo);
    expect(mime.trimEnd().endsWith('--mista_F--')).toBe(true);
  });

  it('endereço inválido não monta mensagem', () => {
    expect(() => montaMime(mensagem({ para: 'nao-e-email' }))).toThrow();
  });
});

describe('SMTP (servidor falso local)', () => {
  let smtp: SmtpFalso;
  const cfg = (extra: Partial<ConfigSmtp> = {}): ConfigSmtp =>
    ({ conectar: conectarNode(smtp.porta), usuario: USUARIO, senha: SENHA, heloNome: 'tiinformatica.net', timeoutMs: 2000, ...extra });
  const env = { de: USUARIO, para: ['cliente@exemplo.com.br', USUARIO], dados: 'Subject: x\r\n\r\n.linha com ponto\r\nfim\r\n' };

  beforeAll(async () => { smtp = await iniciarSmtpFalso({ usuario: USUARIO, senha: SENHA }); });
  afterAll(async () => smtp?.encerrar());
  beforeEach(() => smtp.reinicia());

  it('envia: AUTH LOGIN, envelope com destinatário + cópia, ponto no início de linha duplicado e desfeito', async () => {
    const r = await enviarSmtp(cfg(), env);
    expect(r).toMatchObject({ tipo: 'enviado' });
    expect(smtp.mensagens).toHaveLength(1);
    expect(smtp.mensagens[0]).toMatchObject({ de: USUARIO, para: ['cliente@exemplo.com.br', USUARIO], usuario: USUARIO, senha: SENHA });
    expect(smtp.mensagens[0].dados).toContain('\r\n.linha com ponto\r\n');
    expect(dotStuff('.a\n..b\nc')).toBe('..a\r\n...b\r\nc\r\n');
  });

  it('autenticação recusada: recusado, nada aceito, a senha não aparece', async () => {
    smtp.reinicia('auth_recusada');
    const r = await enviarSmtp(cfg(), env);
    expect(r).toMatchObject({ tipo: 'recusado', etapa: 'autenticacao', codigo: 535 });
    expect(JSON.stringify(r)).not.toContain(SENHA);
    expect(smtp.mensagens).toHaveLength(0);
  });

  it('destinatário recusado ou conteúdo recusado: recusado (certeza de não aceito)', async () => {
    smtp.reinicia('rcpt_recusado');
    expect(await enviarSmtp(cfg(), env)).toMatchObject({ tipo: 'recusado', etapa: 'destinatario', codigo: 550 });
    smtp.reinicia('dados_recusados');
    expect(await enviarSmtp(cfg(), env)).toMatchObject({ tipo: 'recusado', etapa: 'conteudo', codigo: 554 });
  });

  it('conteúdo transmitido sem resposta final: INCERTO (pode ter sido entregue)', async () => {
    smtp.reinicia('sem_resposta_final');
    const r = await enviarSmtp(cfg({ timeoutMs: 300 }), env);
    expect(r).toMatchObject({ tipo: 'incerto', etapa: 'conteudo' });
    expect(smtp.mensagens).toHaveLength(1);
  });

  it('servidor fora do ar: recusado na conexão', async () => {
    const r = await enviarSmtp(cfg({ conectar: conectarNode(1) }), env);
    expect(r).toMatchObject({ tipo: 'recusado', etapa: 'conexao' });
  });
});

describe('regras do envio', () => {
  const doc = (extra = {}) => ({ status: 'issued', ambiente: 'producao', invoiceId: 'inv', chaveAcesso: '3'.repeat(44), ...extra });

  it('autorizada → DANFE + XML; cancelada → cancelamento; outros estados não', () => {
    expect(planoEmail(doc())).toEqual({ tipo: 'autorizacao' });
    expect(planoEmail(doc({ status: 'cancelled' }))).toEqual({ tipo: 'cancelamento' });
    for (const status of ['submitting', 'queued', 'processing', 'error']) expect(planoEmail(doc({ status }))).toHaveProperty('recusa');
    expect(planoEmail(doc({ chaveAcesso: null }))).toHaveProperty('recusa');
    expect(planoEmail(doc({ ambiente: 'xyz' }))).toHaveProperty('recusa');
  });

  it('não repete: envio em andamento, ou o mesmo e-mail há menos de 2 minutos', () => {
    const agora = Date.now();
    expect(recusaEnvioRepetido([{ destinatario: 'a@b.com', status: 'enviando', criadoEm: new Date(agora) }], 'x@y.com', agora)).toMatch(/andamento/);
    expect(recusaEnvioRepetido([{ destinatario: 'a@b.com', status: 'enviado', criadoEm: new Date(agora - 1000) }], 'a@b.com', agora)).toMatch(/acabou de ser enviada/);
    expect(recusaEnvioRepetido([{ destinatario: 'a@b.com', status: 'enviado', criadoEm: new Date(agora - ESPERA_REENVIO_MS - 1) }], 'a@b.com', agora)).toBeNull();
    expect(recusaEnvioRepetido([{ destinatario: 'a@b.com', status: 'enviado', criadoEm: new Date(agora) }], 'outro@b.com', agora)).toBeNull();
    expect(recusaEnvioRepetido([{ destinatario: 'a@b.com', status: 'recusado', criadoEm: new Date(agora) }], 'a@b.com', agora)).toBeNull();
  });

  it('corpo aceito pela Edge: exatamente { documentoId, destinatario, usuarioId }', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    expect(lePedidoEmail({ documentoId: id, destinatario: ' A@B.com.br ', usuarioId: 'u' })).toEqual({ documentoId: id, destinatario: 'a@b.com.br', usuarioId: 'u' });
    expect(lePedidoEmail({ documentoId: id, destinatario: 'a@b.com.br', usuarioId: 'u', copia: 'x@y.com' })).toBeNull();
    expect(lePedidoEmail({ documentoId: id, destinatario: 'invalido', usuarioId: 'u' })).toBeNull();
    expect(mascaraEmail('fulano@gmail.com')).toBe('f…@gmail.com');
  });

  it('conteúdo: produção sem aviso; homologação marcada SEM VALOR FISCAL; cancelamento dito no assunto', () => {
    const base = { emitente: 'TI Informática', numero: 116, serie: 1, chaveAcesso: '3'.repeat(44), valorTotal: '3.80', emitidaEm: '2026-11-09T21:14:51-03:00', canceladaEm: null, contato: USUARIO };
    const prod = conteudoEmail({ ...base, tipo: 'autorizacao', ambiente: 'producao' });
    expect(prod.assunto).toBe('NF-e nº 116, série 1 — TI Informática');
    expect(prod.texto).toMatch(/R\$\s3,80/);
    expect(prod.texto).not.toMatch(/HOMOLOGAÇÃO/);
    const homolog = conteudoEmail({ ...base, tipo: 'autorizacao', ambiente: 'homologacao' });
    expect(homolog.assunto.startsWith('[HOMOLOGAÇÃO - SEM VALOR FISCAL]')).toBe(true);
    const canc = conteudoEmail({ ...base, tipo: 'cancelamento', ambiente: 'producao', canceladaEm: '2026-11-10T09:19:07-03:00' });
    expect(canc.assunto).toMatch(/^Cancelamento da NF-e nº 116/);
    expect(canc.texto).toContain('CANCELADA em 10/11/2026');
    expect(conteudoEmail({ ...base, tipo: 'autorizacao', ambiente: 'producao', emitente: '<script>' }).html).not.toContain('<script>');
  });
});

describe('envio automático (Etapa 8.4)', () => {
  it('trava só com o literal "true"; corpo exato { documentoId, automatico: true }', () => {
    expect(emailAutomaticoHabilitado('true')).toBe(true);
    for (const v of [undefined, '', 'TRUE', 'false', '1']) expect(emailAutomaticoHabilitado(v)).toBe(false);
    const id = '00000000-0000-4000-8000-000000000001';
    expect(lePedidoEmailAutomatico({ documentoId: id, automatico: true })).toEqual({ documentoId: id });
    expect(lePedidoEmailAutomatico({ documentoId: id, automatico: 'true' })).toBeNull();
    expect(lePedidoEmailAutomatico({ documentoId: id, automatico: true, destinatario: 'a@b.com' })).toBeNull();
  });

  it('dispara só na passagem para autorizada/cancelada; manda uma vez por tipo', () => {
    expect(pedeEmailAutomatico(true, 'issued')).toBe(true);
    expect(pedeEmailAutomatico(true, 'cancelled')).toBe(true);
    expect(pedeEmailAutomatico(false, 'issued')).toBe(false);
    expect(pedeEmailAutomatico(true, 'error')).toBe(false);
    expect(jaEnviadoAutomatico([{ tipo: 'autorizacao', status: 'recusado' }], 'autorizacao')).toBe(false);
    for (const status of ['enviado', 'enviando', 'incerto']) expect(jaEnviadoAutomatico([{ tipo: 'autorizacao', status }], 'autorizacao')).toBe(true);
    expect(jaEnviadoAutomatico([{ tipo: 'autorizacao', status: 'enviado' }], 'cancelamento')).toBe(false);
  });

  it('o disparo chama a nfe-email com o segredo interno e nunca lança erro', async () => {
    const chamadas: Array<{ url: string; corpo: string; segredo: string }> = [];
    let tarefa: Promise<unknown> | null = null;
    const f = (async (url: string, init: RequestInit) => {
      chamadas.push({ url, corpo: String(init.body), segredo: (init.headers as Record<string, string>)['x-fiscal-secret'] });
      return new Response('{"tipo":"enviado"}', { status: 200 });
    }) as unknown as typeof fetch;
    disparaEmailAutomatico({ urlFuncoes: 'http://local/functions/v1/', segredo: 's', fetch: f, log: () => {}, emSegundoPlano: (p) => { tarefa = p; } }, 'doc-1');
    await tarefa;
    expect(chamadas).toEqual([{ url: 'http://local/functions/v1/nfe-email', corpo: '{"documentoId":"doc-1","automatico":true}', segredo: 's' }]);
    const quebrado = (async () => { throw new Error('rede'); }) as unknown as typeof fetch;
    let t2: Promise<unknown> | null = null;
    expect(() => disparaEmailAutomatico({ urlFuncoes: 'http://x', segredo: 's', fetch: quebrado, log: () => {}, emSegundoPlano: (p) => { t2 = p; } }, 'd')).not.toThrow();
    await expect(t2).resolves.toBeUndefined();
    expect(() => disparaEmailAutomatico(null, 'd')).not.toThrow();
  });
});
