// JSON canônico + SHA-256 — o mesmo algoritmo de lib/fiscal/nfe-payload.ts
// (jsonCanonico/hashPayload), reescrito aqui porque as Edge Functions só
// enxergam supabase/functions. Um teste cruzado (Node × Deno) garante que os
// dois produzem exatamente o mesmo hash para o mesmo payload.
//
// Regras: chaves de objeto ordenadas (ordem padrão de sort do JS) em todos os
// níveis; `undefined` some; arrays mantêm a ordem; número não finito é erro.
// Sem nada de Deno: roda igual no Vitest.

export function jsonCanonico(valor: unknown): string {
  if (valor === null || typeof valor !== 'object') {
    if (typeof valor === 'number' && !Number.isFinite(valor)) {
      throw new Error('jsonCanonico: número não finito');
    }
    return JSON.stringify(valor);
  }
  if (Array.isArray(valor)) return `[${valor.map(jsonCanonico).join(',')}]`;
  const obj = valor as Record<string, unknown>;
  const pares = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${jsonCanonico(obj[k])}`);
  return `{${pares.join(',')}}`;
}

export async function sha256Hex(texto: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
