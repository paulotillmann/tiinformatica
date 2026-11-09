// @vitest-environment node
//
// Etapa 7 — migration 0018 num Postgres DESCARTÁVEL com todas as migrations:
// pedido de cancelamento (motivo/quando/quem) só com a nota autorizada,
// cancelada_em automática na passagem issued → cancelled, nota cancelada
// imutável quanto ao cancelamento, e o rollback.
//
// Exige NFE_TEST_DATABASE_URL local; sem ela, é pulado.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { criarBancoDescartavel, temBancoDescartavel, type BancoDescartavel } from '../helpers/banco-descartavel';

const sha = (b: string) => createHash('sha256').update(b).digest('hex');
const MOTIVO = 'Venda desfeita a pedido do cliente';

describe.skipIf(!temBancoDescartavel)('Etapa 7 — migration 0018: cancelamento', { timeout: 60_000 }, () => {
  let banco: BancoDescartavel;
  let seq = 0;

  /** Documento pelo caminho normal (submitting → issued) sob os triggers. */
  async function documento(status: 'issued' | 'error' = 'issued') {
    const id = randomUUID();
    const n = ++seq;
    await banco.sql`insert into nfe_documentos (id, origem_tipo, origem_id, ambiente) values (${id}, 'venda', ${randomUUID()}, 'homologacao')`;
    await banco.sql`update nfe_documentos set payload_envio = '{}'::jsonb, payload_hash = ${sha(`p-${id}`)}, envio_iniciado_em = now() where id = ${id}`;
    if (status === 'error') {
      await banco.sql`update nfe_documentos set status = 'error' where id = ${id}`;
      return id;
    }
    await banco.sql`update nfe_documentos set status = 'issued', invoice_id = ${`inv-${id}`}, numero = ${n}, serie = 1,
      chave_acesso = ${String(n).padStart(44, '7')}, protocolo = ${`1312600000${n}`}, emitida_em = now() where id = ${id}`;
    return id;
  }
  const pede = (id: string, motivo = MOTIVO) =>
    banco.sql`update nfe_documentos set cancelamento_motivo = ${motivo}, cancelamento_solicitado_em = now(), cancelamento_solicitado_por = 'u-1' where id = ${id}`;
  const linha = async (id: string) =>
    (await banco.sql`select status, cancelada_em, cancelamento_motivo, cancelamento_solicitado_em, cancelamento_solicitado_por from nfe_documentos where id = ${id}`)[0];

  beforeAll(async () => {
    banco = await criarBancoDescartavel();
  }, 120_000);
  afterAll(async () => banco?.encerrar(), 60_000);

  it('colunas novas anuláveis; linhas existentes não mudam', async () => {
    const cols = await banco.sql`select column_name, is_nullable from information_schema.columns
      where table_name = 'nfe_documentos' and column_name like 'cancelamento%' order by 1`;
    expect(cols).toEqual([
      { column_name: 'cancelamento_motivo', is_nullable: 'YES' },
      { column_name: 'cancelamento_solicitado_em', is_nullable: 'YES' },
      { column_name: 'cancelamento_solicitado_por', is_nullable: 'YES' },
    ]);
    const id = await documento();
    expect(await linha(id)).toMatchObject({ cancelada_em: null, cancelamento_motivo: null });
  });

  it('pedido numa nota autorizada: grava, pode ser limpo (recusa da Notaas) e refeito', async () => {
    const id = await documento();
    await pede(id);
    expect(await linha(id)).toMatchObject({ status: 'issued', cancelamento_motivo: MOTIVO, cancelamento_solicitado_por: 'u-1' });
    await banco.sql`update nfe_documentos set cancelamento_motivo = null, cancelamento_solicitado_em = null, cancelamento_solicitado_por = null where id = ${id}`;
    expect(await linha(id)).toMatchObject({ cancelamento_motivo: null, cancelamento_solicitado_em: null });
    await pede(id, 'Outro motivo de cancelamento');
    expect((await linha(id)).cancelamento_motivo).toBe('Outro motivo de cancelamento');
  });

  it('motivo fora de 15–255 ou pedido incompleto: recusado pelo banco', async () => {
    const id = await documento();
    await expect(pede(id, 'curto')).rejects.toThrow(/cancelamento_motivo_check/);
    await expect(pede(id, 'x'.repeat(256))).rejects.toThrow(/cancelamento_motivo_check/);
    await expect(banco.sql`update nfe_documentos set cancelamento_motivo = ${MOTIVO} where id = ${id}`).rejects.toThrow(/cancelamento_pedido_check/);
  });

  it('pedido em nota não autorizada: recusado', async () => {
    const id = await documento('error');
    await expect(pede(id)).rejects.toThrow(/pedido de cancelamento só muda com a nota autorizada/);
  });

  it('issued → cancelled preenche cancelada_em sozinho; depois nada do cancelamento muda', async () => {
    const id = await documento();
    await pede(id);
    await banco.sql`update nfe_documentos set status = 'cancelled' where id = ${id}`;
    const r = await linha(id);
    expect(r.status).toBe('cancelled');
    expect(r.cancelada_em).not.toBeNull();
    expect(r.cancelamento_motivo).toBe(MOTIVO); // o pedido fica registrado
    await expect(banco.sql`update nfe_documentos set cancelada_em = now() - interval '1 day' where id = ${id}`).rejects.toThrow(/cancelada_em só é gravada/);
    await expect(banco.sql`update nfe_documentos set cancelamento_motivo = 'Outro motivo de cancelamento' where id = ${id}`).rejects.toThrow(/pedido de cancelamento só muda/);
    await expect(banco.sql`update nfe_documentos set cancelamento_motivo = null, cancelamento_solicitado_em = null, cancelamento_solicitado_por = null where id = ${id}`).rejects.toThrow(/pedido de cancelamento só muda/);
    await expect(banco.sql`update nfe_documentos set status = 'issued' where id = ${id}`).rejects.toThrow(/nota cancelada não muda de status/);
  });

  it('cancelada_em não é gravada fora da passagem para cancelled', async () => {
    const id = await documento();
    await expect(banco.sql`update nfe_documentos set cancelada_em = now() where id = ${id}`).rejects.toThrow(/cancelada_em só é gravada/);
  });

  it('cancelada_em informada na passagem é mantida (não sobrescrita)', async () => {
    const id = await documento();
    const quando = new Date('2026-11-06T18:00:00.000Z');
    await banco.sql`update nfe_documentos set status = 'cancelled', cancelada_em = ${quando.toISOString()}::timestamptz where id = ${id}`;
    expect(new Date((await linha(id)).cancelada_em as string).getTime()).toBe(quando.getTime());
  });

  it('rollback (db/rollbacks/0018) remove colunas, gatilho e função; o resto fica', async () => {
    const outro = await criarBancoDescartavel();
    try {
      // Rollbacks em ordem inversa (0020 → 0019 → 0018), como num rollback real.
      const conexao = await outro.sql.reserve();
      try {
        for (const r of ['0020_nfe_xml_eventos', '0019_nfe_producao', '0018_nfe_cancelamento']) {
          await conexao.unsafe(readFileSync(resolve(__dirname, `../../db/rollbacks/${r}.down.sql`), 'utf8'));
        }
      } finally {
        conexao.release();
      }
      expect(await outro.sql`select column_name from information_schema.columns where table_name = 'nfe_documentos' and column_name like 'cancelamento%'`).toEqual([]);
      expect(await outro.sql`select proname from pg_proc where proname = 'nfe_documentos_cancelamento'`).toEqual([]);
      const trg = await outro.sql`select tgname from pg_trigger where tgrelid = 'nfe_documentos'::regclass and not tgisinternal order by 1`;
      expect(trg.map((r) => r.tgname)).toEqual(['nfe_documentos_protege_historico']);
      expect(await outro.sql`select column_name from information_schema.columns where table_name = 'nfe_documentos' and column_name = 'cancelada_em'`).toHaveLength(1);
    } finally {
      await outro.encerrar();
    }
  }, 120_000);
});
