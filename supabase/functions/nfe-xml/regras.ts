// Regras puras da nfe-xml (sem Deno, sem banco): o corpo aceito. O Vitest
// importa daqui sem carregar os Secrets das Edges.

import { leCorpo } from '../nfe-emitir/regras.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Corpo aceito: { documentoId } ou { documentoId, tipo: 'cancelamento' }. Nada mais. */
export function lePedidoXml(corpo: unknown): { documentoId: string; tipo: 'autorizado' | 'cancelamento' } | null {
  const id = leCorpo(corpo);
  if (id) return { documentoId: id, tipo: 'autorizado' };
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) return null;
  const c = corpo as Record<string, unknown>;
  if (Object.keys(c).sort().join(',') !== 'documentoId,tipo' || c.tipo !== 'cancelamento') return null;
  return typeof c.documentoId === 'string' && UUID.test(c.documentoId) ? { documentoId: c.documentoId.toLowerCase(), tipo: 'cancelamento' } : null;
}
