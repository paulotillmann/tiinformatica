// Sobe as Edge Functions fiscais REAIS (supabase/functions/_testes/
// servidor-fiscal.ts) num processo Deno local, com rede limitada a
// 127.0.0.1/localhost (--allow-net) e um ambiente mínimo — nada do .env do
// projeto chega ao processo.

import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { exigeHostLocal } from './rede-local';

export const DENO = process.env.NFE_DENO_BIN ?? '';
export const RAIZ = resolve(__dirname, '../..');
export const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function portaLivre(): Promise<number> {
  return new Promise((r) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const porta = (s.address() as { port: number }).port;
      s.close(() => r(porta));
    });
  });
}

/** Só o necessário para o Deno rodar no Windows — nada do .env do projeto. */
export function envMinimo(extra: Record<string, string>): NodeJS.ProcessEnv {
  const base: Record<string, string | undefined> = {};
  for (const k of ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'HOME', 'DENO_DIR']) {
    if (process.env[k]) base[k] = process.env[k];
  }
  // O projeto declara NODE_ENV obrigatório em ProcessEnv; o Deno não precisa dele.
  return { ...base, ...extra } as NodeJS.ProcessEnv;
}

export interface EdgeLocal {
  processo: ChildProcess;
  url: string;
  /** stdout + stderr acumulados (para varrer segredos). */
  logs(): string;
}

export async function subirEdgeLocal(env: {
  segredoInterno: string;
  apiKey: string;
  notaasBaseUrl: string;
  bancoUrl: string;
  segredoWebhook?: string;
  timeoutEmissaoMs?: number;
  timeoutStatusMs?: number;
  /**
   * NFE_EMISSAO_HABILITADA da Edge (segunda trava, E6A). Padrão "true" só
   * aqui, no teste local contra o mock; null = variável ausente.
   */
  emissaoHabilitada?: string | null;
  /** NFE_PRODUCAO_AUTORIZADA da Edge (Etapa 9). Padrão: ausente (só homologação). */
  producaoAutorizada?: string | null;
  /** NOTAAS_ORG_TOKEN + NOTAAS_PROJECT_ID (conferência de ambiente). Padrão: ausentes. */
  org?: { token: string; projetoId: string } | null;
  /** SMTP falso local da Etapa 8 (sem TLS, só 127.0.0.1). Padrão: ausente. */
  smtp?: { porta: number; usuario: string; senha: string; copia?: string } | null;
  /** NFE_EMAIL_AUTOMATICO da Edge (Etapa 8.4). Padrão: ausente (desligado). */
  emailAutomatico?: string | null;
}): Promise<EdgeLocal> {
  // Nada de apontar a Edge para fora da máquina, nem por engano.
  exigeHostLocal(env.notaasBaseUrl);
  exigeHostLocal(env.bancoUrl.replace(/^postgres(ql)?:/, 'http:'));
  const porta = await portaLivre();
  const url = `http://127.0.0.1:${porta}`;
  const processo = spawn(DENO, [
    'run', '--no-lock', '--node-modules-dir=none', '--allow-env', '--allow-net=127.0.0.1,localhost',
    'supabase/functions/_testes/servidor-fiscal.ts',
  ], {
    cwd: RAIZ,
    env: envMinimo({
      PORTA_TESTE: String(porta),
      // O disparo do e-mail automático chama a nfe-email neste mesmo servidor.
      NFE_FUNCOES_URL: url,
      ...(env.emailAutomatico ? { NFE_EMAIL_AUTOMATICO: env.emailAutomatico } : {}),
      FISCAL_EDGE_SECRET: env.segredoInterno,
      NOTAAS_API_KEY: env.apiKey,
      NOTAAS_BASE_URL: env.notaasBaseUrl,
      NOTAAS_TIMEOUT_EMISSAO_MS: String(env.timeoutEmissaoMs ?? 1500),
      NOTAAS_TIMEOUT_STATUS_MS: String(env.timeoutStatusMs ?? 1500),
      NOTAAS_TIMEOUT_CANCELAMENTO_MS: '1500',
      ...(env.segredoWebhook ? { NOTAAS_WEBHOOK_SECRET: env.segredoWebhook } : {}),
      ...(env.emissaoHabilitada === null ? {} : { NFE_EMISSAO_HABILITADA: env.emissaoHabilitada ?? 'true' }),
      ...(env.producaoAutorizada ? { NFE_PRODUCAO_AUTORIZADA: env.producaoAutorizada } : {}),
      ...(env.org ? { NOTAAS_ORG_TOKEN: env.org.token, NOTAAS_PROJECT_ID: env.org.projetoId, NOTAAS_TIMEOUT_ORG_MS: '1500' } : {}),
      ...(env.smtp ? {
        SMTP_HOST: '127.0.0.1', SMTP_PORTA: String(env.smtp.porta), SMTP_SEM_TLS_LOCAL: 'true', SMTP_TIMEOUT_MS: '1500',
        SMTP_USUARIO: env.smtp.usuario, SMTP_SENHA: env.smtp.senha, ...(env.smtp.copia ? { NFE_EMAIL_COPIA: env.smtp.copia } : {}),
      } : {}),
      SUPABASE_DB_URL: env.bancoUrl,
      NO_COLOR: '1',
    }),
  });
  let saida = '';
  processo.stdout!.on('data', (d: Buffer) => (saida += d.toString()));
  processo.stderr!.on('data', (d: Buffer) => (saida += d.toString()));
  for (let i = 0; i < 600 && !saida.includes('SERVIDOR_TESTE_PRONTO'); i++) {
    if (processo.exitCode !== null) throw new Error(`Edge saiu: ${saida.slice(-2000)}`);
    await esperar(100);
  }
  if (!saida.includes('SERVIDOR_TESTE_PRONTO')) throw new Error(`Edge não subiu: ${saida.slice(-2000)}`);
  return { processo, url, logs: () => saida };
}
