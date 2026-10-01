// Entrega de webhook "como a Notaas": corpo JSON assinado com HMAC-SHA256
// (header X-Notaas-Signature: sha256=<hex>), enviado à Edge LOCAL.

import { createHmac } from 'node:crypto';
import { exigeHostLocal } from './rede-local';

export function assinaWebhook(segredo: string, corpo: string): string {
  return `sha256=${createHmac('sha256', segredo).update(corpo, 'utf8').digest('hex')}`;
}

export async function enviaWebhook(
  urlEdge: string,
  entrega: unknown,
  opcoes: { segredo: string | null; assinatura?: string; headers?: Record<string, string> },
): Promise<{ status: number; corpo: Record<string, unknown> }> {
  const url = `${urlEdge}/nfe-webhook`;
  exigeHostLocal(url);
  const corpo = typeof entrega === 'string' ? entrega : JSON.stringify(entrega);
  const assinatura = opcoes.assinatura ?? (opcoes.segredo ? assinaWebhook(opcoes.segredo, corpo) : undefined);
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(assinatura ? { 'X-Notaas-Signature': assinatura } : {}),
      ...opcoes.headers,
    },
    body: corpo,
  });
  const texto = await resp.text();
  let lido: Record<string, unknown> = {};
  try {
    lido = JSON.parse(texto);
  } catch {
    lido = { bruto: texto };
  }
  return { status: resp.status, corpo: lido };
}
