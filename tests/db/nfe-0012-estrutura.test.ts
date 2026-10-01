import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { STATUS_NFE, STATUS_NFE_ATIVOS, ORIGENS_NFE } from '@/db/schema/fiscal';

// Checagens estáticas da 0012 (sem banco). O comportamento das constraints,
// do índice parcial e do trigger foi testado num PostgreSQL 17 descartável;
// aqui fica o que pode regredir por edição de texto: schema e migration
// divergindo, ou a 0012 passando a mexer no que não devia.
// Sem os comentários SQL: o cabeçalho da 0012 cita contas_pagar e as travas
// justamente para dizer que não mexe nelas.
const ler = (p: string) =>
  readFileSync(resolve(__dirname, '../..', p), 'utf8').replace(/--.*$/gm, '');
const mig = ler('db/migrations/0012_nfe_emissao_idempotencia.sql');
const down = ler('db/rollbacks/0012_nfe_emissao_idempotencia.down.sql');
const lista = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(', ');

describe('migration 0012 — emissão e idempotência da NF-e', () => {
  it('só altera nfe_documentos', () => {
    const alvos = [...mig.matchAll(/(?:ALTER TABLE|\bON)\s+"([a-z_]+)"/g)].map((m) => m[1]);
    expect(alvos.length).toBeGreaterThan(0);
    expect(new Set(alvos)).toEqual(new Set(['nfe_documentos']));
  });

  it('não traz o drift de contas_pagar.categoria', () => {
    expect(mig).not.toMatch(/ALTER TABLE "contas_pagar"/);
  });

  it('não relaxa as travas da Parte 1 (homologação, RLS, grants)', () => {
    expect(mig).not.toMatch(/trava_homologacao/);
    expect(mig).not.toMatch(/DISABLE ROW LEVEL SECURITY|GRANT /i);
    expect(down).not.toMatch(/trava_homologacao|DISABLE ROW LEVEL SECURITY|GRANT /i);
  });

  it('CHECK de status igual a STATUS_NFE, com submitting e sem draft/ready', () => {
    expect(STATUS_NFE).toContain('submitting');
    expect(STATUS_NFE).not.toContain('draft');
    expect(STATUS_NFE).not.toContain('ready');
    expect(mig).toContain(`"nfe_documentos"."status" IN (${lista(STATUS_NFE)})`);
  });

  it('índice de uma NF-e ativa por origem cobre exatamente STATUS_NFE_ATIVOS (issued incluso)', () => {
    expect(STATUS_NFE_ATIVOS).toContain('issued');
    expect(mig).toContain(
      `CREATE UNIQUE INDEX "nfe_documentos_origem_ativa_idx" ON "nfe_documentos" USING btree ("origem_tipo","origem_id") WHERE "nfe_documentos"."status" IN (${lista(STATUS_NFE_ATIVOS)})`,
    );
  });

  it('origem_tipo aceita só ORIGENS_NFE', () => {
    expect(mig).toContain(`"nfe_documentos"."origem_tipo" IN (${lista(ORIGENS_NFE)})`);
  });

  it('chave_idempotencia é gerada no formato venda:<origem_id>:t<tentativa>', () => {
    expect(mig).toContain(
      `"chave_idempotencia" text GENERATED ALWAYS AS ("origem_tipo" || ':' || "origem_id"::text || ':t' || "tentativa"::text) STORED NOT NULL`,
    );
  });

  it('trigger de histórico é criado e o rollback o remove', () => {
    expect(mig).toMatch(/CREATE TRIGGER "nfe_documentos_protege_historico"\s+BEFORE INSERT OR UPDATE OR DELETE/);
    expect(down).toContain('DROP TRIGGER IF EXISTS "nfe_documentos_protege_historico"');
    expect(down).toContain('DROP FUNCTION IF EXISTS "nfe_documentos_protege_historico"()');
  });

  it('rollback remove toda coluna criada e restaura o CHECK de status da 0011', () => {
    const criadas = [...mig.matchAll(/ADD COLUMN "([a-z_]+)"/g)].map((m) => m[1]);
    expect(criadas).toHaveLength(11);
    for (const c of criadas) expect(down).toContain(`DROP COLUMN IF EXISTS "${c}"`);
    expect(down).toContain(`"status" IN ('queued', 'processing', 'issued', 'error', 'cancelled', 'inutilized')`);
    expect(down).toContain(`ALTER COLUMN "status" SET DEFAULT 'queued'`);
  });
});
