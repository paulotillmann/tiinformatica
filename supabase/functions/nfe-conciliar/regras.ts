// Regras puras da conciliação (sem Deno, sem banco): leitura do pedido e
// conferência de que a nota achada na Notaas é a deste documento.

import type { StatusNotaasOk } from '../_shared/notaas.ts';
import { limpaExterno } from '../_shared/nfe-estado.ts';
import { tpAmbEsperado } from '../_shared/ambiente-nfe.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID = /^[A-Za-z0-9_-]{8,100}$/;
const JANELA_ANTES_MS = 2 * 60_000;
const JANELA_DEPOIS_MS = 30 * 60_000;

export interface Pedido { documentoId: string; invoiceId: string; motivo: string; usuarioId: string }

export function lePedidoConciliacao(corpo: unknown): Pedido | null {
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) return null;
  const c = corpo as Record<string, unknown>;
  const chaves = Object.keys(c).sort().join(',');
  if (chaves !== 'documentoId,invoiceId,motivo,usuarioId') return null;
  const motivo = limpaExterno(c.motivo, 500);
  if (typeof c.documentoId !== 'string' || !UUID.test(c.documentoId)) return null;
  if (typeof c.invoiceId !== 'string' || !ID.test(c.invoiceId)) return null;
  if (typeof c.usuarioId !== 'string' || !c.usuarioId || c.usuarioId.length > 100) return null;
  if (!motivo) return null;
  return { documentoId: c.documentoId.toLowerCase(), invoiceId: c.invoiceId, motivo, usuarioId: c.usuarioId };
}

export interface DocConciliacao {
  id: string;
  status: string;
  ambiente: string;
  invoiceId: string | null;
  envioIniciadoEm: Date | null;
  envioProcessandoEm: Date | null;
  envioIncerto: boolean;
  destinatarioDocumento: string | null;
  valorTotal: string | null;
}

const centavos = (v: string | number | null | undefined) => (v === null || v === undefined ? null : Math.round(Number(v) * 100));

/** Confere se a nota da Notaas é a deste documento. Lista o que não bateu. */
export function confereEvidencia(doc: DocConciliacao, r: StatusNotaasOk): string[] {
  const falhas: string[] = [];
  if (r.status !== 'issued' && r.status !== 'cancelled') falhas.push(`status_${r.status}`);
  if (r.modelo !== 55) falhas.push('modelo');
  if (r.tpAmb === null || r.tpAmb !== tpAmbEsperado(doc.ambiente)) falhas.push('ambiente');
  const dest = (doc.destinatarioDocumento ?? '').replace(/\D/g, '');
  if (!dest || r.destCpfCnpj !== dest) falhas.push('destinatario');
  if (centavos(doc.valorTotal) === null || centavos(r.valorTotal) !== centavos(doc.valorTotal)) falhas.push('valor_total');
  const base = (doc.envioProcessandoEm ?? doc.envioIniciadoEm)?.getTime() ?? null;
  const criada = r.criadaEm ? Date.parse(r.criadaEm) : null;
  if (base === null || criada === null || criada < base - JANELA_ANTES_MS || criada > base + JANELA_DEPOIS_MS) falhas.push('data_criacao');
  return falhas;
}
