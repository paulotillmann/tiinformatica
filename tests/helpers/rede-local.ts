// Trava de rede dos testes de integração fiscal: só localhost.
//
// `instalaBloqueioRedeExterna()` troca o fetch global por um que RECUSA,
// antes de abrir qualquer conexão, toda URL cujo host não seja local. A Edge
// (Deno) roda com --allow-net=127.0.0.1,localhost, que faz o mesmo do lado
// dela. Nenhum teste consegue alcançar a Notaas ou o Supabase reais.

const HOSTS_LOCAIS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export class RedeExternaBloqueada extends Error {}

export function exigeHostLocal(url: string | URL): URL {
  const u = new URL(String(url));
  if (!HOSTS_LOCAIS.has(u.hostname)) {
    throw new RedeExternaBloqueada(`Teste tentou acessar host externo (${u.hostname}); abortado.`);
  }
  return u;
}

export function instalaBloqueioRedeExterna(): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = (async (entrada: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof entrada === 'string' || entrada instanceof URL ? entrada : entrada.url;
    exigeHostLocal(url);
    return original(entrada, init);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}
