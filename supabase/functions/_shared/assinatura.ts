// Verificação de assinatura HMAC-SHA256 dos webhooks da Notaas.
//
// Header `X-Notaas-Signature` = HMAC-SHA256(secret, rawBody) em hex. A doc
// diverge quanto ao prefixo: docs/webhooks diz `sha256=<hex>` (é o que o
// painel da Notaas envia — sem o prefixo o teste oficial dava 401), e
// docs/nfe/webhooks mostra só `<hex>`. Aceitamos os dois; o HMAC exigido é o
// mesmo, então isso não afrouxa nada. O corpo tem de ser o texto exatamente
// como chegou — reserializar o JSON muda espaços/ordem e invalida a assinatura.
//
// Sem nada de Deno aqui de propósito: o módulo roda igual no Vitest (Node).

const encoder = new TextEncoder();

export async function hmacSha256Hex(segredo: string, corpo: string): Promise<string> {
  const chave = await crypto.subtle.importKey(
    'raw',
    encoder.encode(segredo),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const assinatura = await crypto.subtle.sign('HMAC', chave, encoder.encode(corpo));
  return Array.from(new Uint8Array(assinatura))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** Comparação em tempo constante, para não vazar por timing quantos caracteres batem. */
export function comparaSegura(a: string, b: string): boolean {
  const ba = encoder.encode(a);
  const bb = encoder.encode(b);
  let diff = ba.length ^ bb.length;
  const n = Math.max(ba.length, bb.length);
  for (let i = 0; i < n; i++) {
    diff |= (ba[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

export async function assinaturaNotaasValida(
  segredo: string,
  corpo: string,
  assinaturaRecebida: string | null,
): Promise<boolean> {
  if (!segredo || !assinaturaRecebida) return false;
  const recebida = assinaturaRecebida.trim().toLowerCase().replace(/^sha256=/, '');
  const esperada = await hmacSha256Hex(segredo, corpo);
  return comparaSegura(esperada, recebida);
}

/**
 * Descreve o FORMATO do header recebido, sem o valor — para o log de uma
 * recusa dizer se o problema é formato (prefixo/tamanho) ou segredo diferente.
 */
export function descreveAssinatura(assinaturaRecebida: string | null): string {
  if (!assinaturaRecebida) return 'ausente';
  const v = assinaturaRecebida.trim();
  const prefixo = /^[a-z0-9]+=/i.exec(v)?.[0] ?? '';
  const resto = v.slice(prefixo.length);
  const tipo = /^[0-9a-f]+$/i.test(resto) ? 'hex' : /^[A-Za-z0-9+/]+=*$/.test(resto) ? 'base64?' : 'outro';
  return `prefixo=${prefixo || 'nenhum'} tipo=${tipo} tamanho=${resto.length}`;
}
