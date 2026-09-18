// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Este arquivo testa as guardas da trava de emissão (`integracao_requisicoes`)
 * no nível do SQL REALMENTE GERADO, não no de um mock que finge um banco.
 *
 * O motivo é que a correção do C-3 e do I-5 mora inteira na cláusula WHERE:
 * um mock que aceita qualquer `.where()` passaria exatamente igual com e sem
 * a guarda — e um teste que passa com a correção revertida não vale nada.
 * Por isso o `db` mockado aqui é um Drizzle de verdade (driver `pg-proxy`),
 * que compila a query e entrega o texto SQL e os parâmetros ao invés de
 * mandá-los para um Postgres.
 */

const { consultas, proximasLinhas } = vi.hoisted(() => ({
  consultas: [] as { sql: string; params: unknown[] }[],
  proximasLinhas: { valor: [] as unknown[][] },
}));

vi.mock('@/lib/db/client', async () => {
  const { drizzle } = await import('drizzle-orm/pg-proxy');
  const db = drizzle(async (sql: string, params: unknown[]) => {
    consultas.push({ sql, params });
    return { rows: proximasLinhas.valor };
  });
  return { db };
});

import {
  registrarResultado,
  adquirirTravaParaRetry,
  idUtilizavel,
} from '@/lib/integrations/base-erp/sales-orders';

const VENDA_ID = 'v1111111-1111-1111-1111-111111111111';

describe('guardas da trava de emissão', () => {
  beforeEach(() => {
    consultas.length = 0;
    proximasLinhas.valor = [];
  });

  describe('I-5: registrarResultado não sobrescreve a reconciliação do webhook', () => {
    it('grava o resultado com uma guarda que exclui linhas já em SUCCESS', async () => {
      await registrarResultado('EMIT_INVOICE', VENDA_ID, { status: 'ERROR' });

      const q = consultas.at(-1)!;
      expect(q.sql).toMatch(/update "integracao_requisicoes"/i);
      // A guarda: a linha só é atualizada se o status atual NÃO for SUCCESS.
      expect(q.sql).toMatch(/"status" <> \$\d+/);
      expect(q.params).toContain('SUCCESS');
      // E continua endereçando a linha certa.
      expect(q.params).toContain('EMIT_INVOICE');
      expect(q.params).toContain(VENDA_ID);
    });

    it('informa ao chamador quando a gravação não aconteceu (linha já em SUCCESS)', async () => {
      proximasLinhas.valor = [];
      await expect(
        registrarResultado('EMIT_INVOICE', VENDA_ID, { status: 'ERROR' }),
      ).resolves.toBe(false);

      proximasLinhas.valor = [['linha-1']];
      await expect(
        registrarResultado('EMIT_INVOICE', VENDA_ID, { status: 'SUCCESS' }),
      ).resolves.toBe(true);
    });
  });

  describe('C-3: adquirirTravaParaRetry', () => {
    it('só move a linha para PENDING quando ela está em ERROR (update condicional)', async () => {
      proximasLinhas.valor = [['linha-1']];

      const adquirida = await adquirirTravaParaRetry('EMIT_INVOICE', VENDA_ID);

      expect(adquirida).toBe(true);

      const q = consultas.at(-1)!;
      expect(q.sql).toMatch(/update "integracao_requisicoes"/i);
      expect(q.sql).toMatch(/returning/i);
      // Escreve PENDING...
      expect(q.params).toContain('PENDING');
      // ...somente sobre uma linha que está em ERROR.
      expect(q.params).toContain('ERROR');
      expect(q.params).toContain(VENDA_ID);
    });

    it('devolve false quando nenhuma linha foi afetada (outra chamada já adquiriu)', async () => {
      proximasLinhas.valor = [];

      await expect(
        adquirirTravaParaRetry('EMIT_INVOICE', VENDA_ID),
      ).resolves.toBe(false);
    });

    it('devolve false se o update afetar mais de uma linha (nunca deveria, mas não segue em dúvida)', async () => {
      proximasLinhas.valor = [['linha-1'], ['linha-2']];

      await expect(
        adquirirTravaParaRetry('EMIT_INVOICE', VENDA_ID),
      ).resolves.toBe(false);
    });
  });

  // I-7 reaproveita esta guarda, que já existia inline em criarPedidoVenda.
  describe('idUtilizavel (guarda de id de resposta remota)', () => {
    it('devolve null para ausente, nulo ou string vazia', () => {
      expect(idUtilizavel(undefined)).toBeNull();
      expect(idUtilizavel(null)).toBeNull();
      expect(idUtilizavel('')).toBeNull();
      expect(idUtilizavel('   ')).toBeNull();
    });

    it('normaliza id numérico ou string para texto', () => {
      expect(idUtilizavel(123)).toBe('123');
      expect(idUtilizavel(' abc ')).toBe('abc');
    });
  });
});
