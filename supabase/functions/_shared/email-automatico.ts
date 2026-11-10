// Disparo do envio AUTOMÁTICO da NF-e ao cliente (Etapa 8.4).
//
// Quem chama: as Edges que mudam o status do documento (nfe-webhook,
// nfe-status, nfe-conciliar), DEPOIS de gravar a mudança, quando a nota
// passa a autorizada (issued) ou cancelada (cancelled). O disparo é um POST
// à Edge nfe-email com { documentoId, automatico: true } — ela decide tudo
// (trava NFE_EMAIL_AUTOMATICO, destinatário do cadastro, não repetir, anexos).
//
// Nunca atrapalha quem chamou: não lança erro, não espera a resposta além do
// prazo, e roda "em segundo plano" (EdgeRuntime.waitUntil quando existe), para
// o webhook da Notaas responder na hora.

const DISPARAM = new Set(['issued', 'cancelled']);

export interface ConfigDisparo {
  /** Base das Edges, ex.: https://<ref>.supabase.co/functions/v1 */
  urlFuncoes: string;
  segredo: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  log?: (linha: string) => void;
  /** EdgeRuntime.waitUntil na plataforma; ausente = promessa solta (testes). */
  emSegundoPlano?: (p: Promise<unknown>) => void;
}

/** A mudança de status pede envio automático? */
export function pedeEmailAutomatico(alterado: boolean, statusDepois: string): boolean {
  return alterado && DISPARAM.has(statusDepois);
}

export function disparaEmailAutomatico(cfg: ConfigDisparo | null, documentoId: string): void {
  if (!cfg || !cfg.urlFuncoes || !cfg.segredo) return;
  const log = cfg.log ?? ((l: string) => console.log(l));
  const f = cfg.fetch ?? fetch;
  const tarefa = (async () => {
    const controle = new AbortController();
    const timer = setTimeout(() => controle.abort(), cfg.timeoutMs ?? 90_000);
    try {
      const resp = await f(`${cfg.urlFuncoes.replace(/\/+$/, '')}/nfe-email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-fiscal-secret': cfg.segredo },
        body: JSON.stringify({ documentoId, automatico: true }),
        signal: controle.signal,
      });
      const corpo = (await resp.json().catch(() => null)) as { tipo?: string; motivo?: string } | null;
      log(`[email-automatico] documento=${documentoId} http=${resp.status} resultado=${corpo?.tipo ?? '-'}${corpo?.motivo ? ` motivo=${corpo.motivo}` : ''}`);
    } catch {
      log(`[email-automatico] ALERTA documento=${documentoId} disparo sem resposta`);
    } finally {
      clearTimeout(timer);
    }
  })();
  if (cfg.emSegundoPlano) cfg.emSegundoPlano(tarefa);
}

/** Configuração a partir do ambiente das Edges (Deno). */
export function disparoDoAmbiente(segredo: string): ConfigDisparo | null {
  const g = globalThis as unknown as { Deno?: { env: { get(k: string): string | undefined } }; EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } };
  const env = g.Deno?.env;
  const base = env?.get('NFE_FUNCOES_URL') || (env?.get('SUPABASE_URL') ? `${env.get('SUPABASE_URL')!.replace(/\/+$/, '')}/functions/v1` : '');
  if (!base || !segredo) return null;
  const waitUntil = g.EdgeRuntime?.waitUntil;
  return { urlFuncoes: base, segredo, emSegundoPlano: waitUntil ? (p) => waitUntil.call(g.EdgeRuntime, p) : undefined };
}
