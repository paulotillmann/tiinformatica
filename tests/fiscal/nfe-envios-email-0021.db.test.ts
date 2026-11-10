// @vitest-environment node
//
// Etapa 8 — migration 0021 (nfe_envios_email) num Postgres DESCARTÁVEL com
// todas as migrations: comprovante permanente de cada envio ao cliente.
//
// Exige NFE_TEST_DATABASE_URL local; sem ela, é pulado.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { criarBancoDescartavel, temBancoDescartavel, type BancoDescartavel } from '../helpers/banco-descartavel';

const sha = (b: string) => createHash('sha256').update(b).digest('hex');

describe.skipIf(!temBancoDescartavel)('Etapa 8 — migration 0021: nfe_envios_email', { timeout: 60_000 }, () => {
  let banco: BancoDescartavel;
  let seq = 0;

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
      chave_acesso = ${String(n).padStart(44, '6')}, protocolo = ${`1312600000${n}`}, emitida_em = now() where id = ${id}`;
    return id;
  }
  const novo = async (documentoId: string, destinatario = 'cliente@exemplo.com.br') =>
    (await banco.sql`insert into nfe_envios_email (documento_id, tipo, destinatario, copia, solicitado_por)
      values (${documentoId}, 'autorizacao', ${destinatario}, 'financeiro@tiinformatica.net', 'u-1') returning id`)[0].id as string;
  const conclui = (id: string, status: string) =>
    banco.sql`update nfe_envios_email set status = ${status}, concluido_em = now(), message_id = 'm@x' where id = ${id}`;

  beforeAll(async () => { banco = await criarBancoDescartavel(); }, 120_000);
  afterAll(async () => banco?.encerrar(), 60_000);

  it('RLS ligado e sem privilégios para anon/authenticated', async () => {
    const [t] = await banco.sql`select relrowsecurity from pg_class where relname = 'nfe_envios_email'`;
    expect(t.relrowsecurity).toBe(true);
    const [p] = await banco.sql`select has_table_privilege('anon', 'nfe_envios_email', 'SELECT') a, has_table_privilege('authenticated', 'nfe_envios_email', 'INSERT') b`;
    expect(p).toEqual({ a: false, b: false });
  });

  it('só NF-e autorizada/cancelada; nasce em enviando, sem resultado; e-mail com cara de e-mail', async () => {
    await expect(novo(await documento('error'))).rejects.toThrow(/só NF-e autorizada ou cancelada/);
    const d = await documento();
    await expect(banco.sql`insert into nfe_envios_email (documento_id, tipo, destinatario, status, solicitado_por) values (${d}, 'autorizacao', 'a@b.com', 'enviado', 'u')`).rejects.toThrow();
    await expect(novo(d, 'sem arroba')).rejects.toThrow(/destinatario_check/);
    await expect(novo(d)).resolves.toBeTruthy();
  });

  it('um envio em andamento por documento; concluído, libera o próximo', async () => {
    const d = await documento();
    const id = await novo(d);
    await expect(novo(d)).rejects.toThrow(/um_em_andamento/);
    await conclui(id, 'enviado');
    await expect(novo(d)).resolves.toBeTruthy();
  });

  it('o resultado é gravado UMA vez; depois nada muda e nada é apagado', async () => {
    const d = await documento();
    const id = await novo(d);
    await expect(banco.sql`update nfe_envios_email set destinatario = 'outro@b.com' where id = ${id}`).rejects.toThrow(/só o resultado/);
    await expect(banco.sql`update nfe_envios_email set status = 'enviado' where id = ${id}`).rejects.toThrow(/conclusao_check/);
    await conclui(id, 'enviado');
    await expect(conclui(id, 'recusado')).rejects.toThrow(/já concluído/);
    await expect(banco.sql`delete from nfe_envios_email where id = ${id}`).rejects.toThrow(/permanentes/);
    await expect(banco.sql`truncate nfe_envios_email`).rejects.toThrow(/permanentes/);
  });

  it('rollback (db/rollbacks/0021) remove tabela, gatilhos e função', async () => {
    const outro = await criarBancoDescartavel();
    try {
      const c = await outro.sql.reserve();
      try {
        await c.unsafe(readFileSync(resolve(__dirname, '../../db/rollbacks/0021_nfe_envios_email.down.sql'), 'utf8'));
      } finally {
        c.release();
      }
      expect((await outro.sql`select to_regclass('nfe_envios_email')::text t`)[0]).toEqual({ t: null });
      expect(await outro.sql`select proname from pg_proc where proname = 'nfe_envios_email_ciclo'`).toEqual([]);
    } finally {
      await outro.encerrar();
    }
  }, 120_000);
});
