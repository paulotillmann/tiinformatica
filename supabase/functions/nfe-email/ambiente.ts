// Liga a nfe-email ao ambiente (Secrets). Usado pelo index.ts e pelo
// servidor de teste — a mesma fiação nos dois.
//
//   SMTP_HOST                  padrão smtp.hostinger.com
//   SMTP_PORTA                 padrão 465 (TLS implícito)
//   SMTP_USUARIO               caixa de saída (ex.: financeiro@tiinformatica.net);
//                              é também o remetente
//   SMTP_SENHA                 senha da caixa — só aqui, nunca em log/resposta
//   NFE_EMAIL_REMETENTE_NOME   nome exibido; padrão "TI Informática"
//   NFE_EMAIL_COPIA            cópia oculta de cada envio; padrão = SMTP_USUARIO
//   NFE_EMAIL_RESPONDER_PARA   Reply-To; padrão = SMTP_USUARIO
//   SMTP_TIMEOUT_MS            opcional, 1000–60000 (padrão 30000)
//   NFE_EMAIL_AUTOMATICO       Etapa 8.4: "true" liga o envio automático quando a
//                              nota fica autorizada/cancelada (lido a cada pedido)
//   SMTP_SEM_TLS_LOCAL         só TESTE: "true" com host 127.0.0.1/localhost
//                              conecta sem TLS (servidor SMTP falso local)
// Sem SMTP_USUARIO e SMTP_SENHA, o envio fica desligado (a Edge recusa).

import { notaasDoAmbiente, sqlDoAmbiente } from '../_shared/ambiente-fiscal.ts';
import { SMTP_SENHA } from '../_shared/fiscal.ts';
import { validaEmail } from '../_shared/email-mime.ts';
import { TIMEOUT_SMTP_MS, type ConexaoSmtp } from '../_shared/smtp.ts';
import { TIMEOUT_XML_MS } from '../_shared/nfe-xml.ts';
import type { DepsEmail } from './handler.ts';

const LOCAIS = new Set(['127.0.0.1', 'localhost']);

export function depsDoAmbiente(): DepsEmail {
  const host = Deno.env.get('SMTP_HOST') || 'smtp.hostinger.com';
  const porta = Number(Deno.env.get('SMTP_PORTA') || 465);
  const usuario = validaEmail(Deno.env.get('SMTP_USUARIO'));
  const semTls = Deno.env.get('SMTP_SEM_TLS_LOCAL') === 'true' && LOCAIS.has(host);
  const copia = validaEmail(Deno.env.get('NFE_EMAIL_COPIA')) ?? usuario;
  const responderPara = validaEmail(Deno.env.get('NFE_EMAIL_RESPONDER_PARA')) ?? usuario;
  const t = Number(Deno.env.get('SMTP_TIMEOUT_MS'));
  const timeoutMs = Number.isFinite(t) && t >= 1000 && t <= 60_000 ? t : TIMEOUT_SMTP_MS;
  const conectar = async (): Promise<ConexaoSmtp> =>
    semTls ? await Deno.connect({ hostname: host, port: porta }) : await Deno.connectTls({ hostname: host, port: porta });

  return {
    sql: sqlDoAmbiente(),
    notaas: notaasDoAmbiente('NOTAAS_TIMEOUT_XML_MS', TIMEOUT_XML_MS),
    smtp: usuario && SMTP_SENHA && Number.isInteger(porta) && porta > 0
      ? { conectar, usuario, senha: SMTP_SENHA, heloNome: usuario.split('@')[1], timeoutMs }
      : null,
    remetente: { email: usuario ?? 'nao-configurado@localhost', nome: Deno.env.get('NFE_EMAIL_REMETENTE_NOME') || 'TI Informática' },
    copia,
    responderPara,
    flagAutomatico: () => Deno.env.get('NFE_EMAIL_AUTOMATICO'),
  };
}
