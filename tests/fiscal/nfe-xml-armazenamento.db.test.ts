// @vitest-environment node
//
// 6E.3 — migration 0017 num Postgres DESCARTÁVEL com todas as migrations:
// nfe_xml_autorizados só inserção, hash conferido pelo próprio banco,
// documento elegível, RLS e privilégios.
//
// Exige NFE_TEST_DATABASE_URL local; sem ela, é pulado.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { criarBancoDescartavel, temBancoDescartavel, type BancoDescartavel } from '../helpers/banco-descartavel';

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

describe.skipIf(!temBancoDescartavel)('6E.3 — migration 0017: XML autorizado só inserção', { timeout: 60_000 }, () => {
  let banco: BancoDescartavel;
  let seq = 0;

  const enviado = (id: string) =>
    banco.sql`update nfe_documentos set payload_envio = '{}'::jsonb, payload_hash = ${sha(`p-${id}`)}, envio_iniciado_em = now() where id = ${id}`;

  /** Documento pelo caminho normal (submitting → issued) sob o trigger de histórico. */
  async function documento(status: 'issued' | 'cancelled' | 'error' | 'submitting' = 'issued') {
    const id = randomUUID();
    const n = ++seq;
    await banco.sql`insert into nfe_documentos (id, origem_tipo, origem_id, ambiente) values (${id}, 'venda', ${randomUUID()}, 'homologacao')`;
    if (status === 'submitting') return id;
    await enviado(id);
    if (status === 'error') {
      await banco.sql`update nfe_documentos set status = 'error' where id = ${id}`;
      return id;
    }
    await banco.sql`update nfe_documentos set status = 'issued', invoice_id = ${`inv-${id}`}, numero = ${n}, serie = 1,
      chave_acesso = ${String(n).padStart(44, '3')}, protocolo = ${`1312600000${n}`} where id = ${id}`;
    if (status === 'cancelled') await banco.sql`update nfe_documentos set status = 'cancelled' where id = ${id}`;
    return id;
  }
  const xmlDe = (id: string) => Buffer.from(`<?xml version="1.0"?><nfeProc versao="4.00"><id>${id}</id></nfeProc>`);
  const grava = (id: string, xml: Buffer, opc: { sha?: string; bytes?: number; ambiente?: string } = {}) =>
    banco.sql`insert into nfe_xml_autorizados (documento_id, ambiente, xml, sha256, bytes)
      values (${id}, ${opc.ambiente ?? 'homologacao'}, ${xml}, ${opc.sha ?? sha(xml)}, ${opc.bytes ?? xml.length})`;
  beforeAll(async () => {
    banco = await criarBancoDescartavel();
  }, 120_000);
  afterAll(async () => banco?.encerrar(), 60_000);

  it('cria a tabela com RLS ligado e sem privilégios para anon/authenticated (e nenhuma tabela de cópia externa)', async () => {
    const t = await banco.sql`select relname, relrowsecurity from pg_class where relname like 'nfe_xml%' and relkind = 'r' order by 1`;
    // nfe_xml_eventos é da 0020 (XML do cancelamento, Etapa 9), com as mesmas garantias.
    expect(t).toEqual([{ relname: 'nfe_xml_autorizados', relrowsecurity: true }, { relname: 'nfe_xml_eventos', relrowsecurity: true }]);
    const [p] = await banco.sql`select has_table_privilege('anon', 'nfe_xml_autorizados', 'SELECT') a,
      has_table_privilege('authenticated', 'nfe_xml_autorizados', 'INSERT') b`;
    expect(p).toEqual({ a: false, b: false });
  });

  it('a 0017 não mexe em nfe_documentos: nenhuma coluna de XML nem trigger de XML', async () => {
    expect(await banco.sql`select column_name from information_schema.columns where table_name = 'nfe_documentos' and column_name like 'xml%'`).toEqual([]);
    const trg = await banco.sql`select tgname from pg_trigger where tgrelid = 'nfe_documentos'::regclass and not tgisinternal order by 1`;
    // protege_historico (0012), cancelamento (0018) e ambiente da configuração (0019); nenhum da 0017.
    expect(trg.map((r) => r.tgname)).toEqual(['nfe_documentos_ambiente_da_configuracao', 'nfe_documentos_cancelamento', 'nfe_documentos_protege_historico']);
  });

  it('grava os bytes exatos (inclusive BOM) de NF-e autorizada e de cancelada', async () => {
    for (const st of ['issued', 'cancelled'] as const) {
      const id = await documento(st);
      const xml = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), xmlDe(id)]);
      await grava(id, xml);
      const [r] = await banco.sql<{ xml: Buffer; obtido_em: unknown; origem: string }[]>`select xml, obtido_em, origem from nfe_xml_autorizados where documento_id = ${id}`;
      expect(Buffer.from(r.xml).equals(xml)).toBe(true);
      expect(r.origem).toBe('notaas');
      expect(r.obtido_em).not.toBeNull();
    }
  });

  it('o banco confere o hash e o tamanho contra os bytes', async () => {
    const id = await documento();
    const xml = xmlDe(id);
    await expect(grava(id, xml, { sha: sha('outra coisa') })).rejects.toThrow(/sha256_check/);
    await expect(grava(id, xml, { sha: 'A'.repeat(64) })).rejects.toThrow(/sha256_check/);
    await expect(grava(id, xml, { bytes: xml.length + 1 })).rejects.toThrow(/bytes_check/);
    await expect(grava(id, Buffer.alloc(0), { bytes: 0 })).rejects.toThrow(/bytes_check/);
  });

  it('só NF-e autorizada/cancelada, do mesmo ambiente, de documento existente', async () => {
    for (const st of ['submitting', 'error'] as const) {
      const id = await documento(st);
      await expect(grava(id, xmlDe(id))).rejects.toThrow(/autorizada ou cancelada/);
    }
    const id = await documento();
    await expect(grava(id, xmlDe(id), { ambiente: 'producao' })).rejects.toThrow(/ambiente/);
    await expect(grava(randomUUID(), xmlDe('x'))).rejects.toThrow(/não existe|foreign key/);
  });

  it('um XML por documento; o mesmo conteúdo não serve a dois documentos', async () => {
    const a = await documento();
    const b = await documento();
    await grava(a, xmlDe(a));
    await expect(grava(a, xmlDe(`${a}-2`))).rejects.toThrow(/nfe_xml_autorizados_pkey/);
    await expect(grava(b, xmlDe(a))).rejects.toThrow(/sha256_unique/);
  });

  it('UPDATE, DELETE e TRUNCATE são recusados; documento com XML não pode ser apagado', async () => {
    const id = await documento();
    await grava(id, xmlDe(id));
    await expect(banco.sql`update nfe_xml_autorizados set origem = 'notaas' where documento_id = ${id}`).rejects.toThrow(/imutáveis \(UPDATE/);
    await expect(banco.sql`update nfe_xml_autorizados set xml = ${Buffer.from('<x/>')}, sha256 = ${sha('<x/>')}, bytes = 4 where documento_id = ${id}`).rejects.toThrow(/imutáveis/);
    await expect(banco.sql`delete from nfe_xml_autorizados where documento_id = ${id}`).rejects.toThrow(/imutáveis \(DELETE/);
    await expect(banco.sql`truncate nfe_xml_autorizados cascade`).rejects.toThrow(/imutáveis \(TRUNCATE/);
    await expect(banco.sql`delete from nfe_documentos where id = ${id}`).rejects.toThrow(/não pode ser apagado|foreign key/);
    expect((await banco.sql`select count(*)::int n from nfe_xml_autorizados where documento_id = ${id}`)[0].n).toBe(1);
  });

  it('o documento segue as regras de antes (issued → cancelled), com o XML intacto', async () => {
    const id = await documento();
    const xml = xmlDe(id);
    await grava(id, xml);
    await banco.sql`update nfe_documentos set status = 'cancelled', cancelada_em = now() where id = ${id}`;
    expect((await banco.sql`select sha256 from nfe_xml_autorizados where documento_id = ${id}`)[0].sha256).toBe(sha(xml));
  });

  it('rollback (db/rollbacks/0017) remove tudo e deixa nfe_documentos como estava', async () => {
    const outro = await criarBancoDescartavel();
    try {
      const antes = await outro.sql`select count(*)::int n from information_schema.columns where table_name = 'nfe_documentos'`;
      // O script tem BEGIN/COMMIT próprios: roda numa conexão reservada, como no psql.
      // Rollbacks em ordem inversa: a 0020 usa a função de imutabilidade da 0017.
      const conexao = await outro.sql.reserve();
      try {
        await conexao.unsafe(readFileSync(resolve(__dirname, '../../db/rollbacks/0020_nfe_xml_eventos.down.sql'), 'utf8'));
        await conexao.unsafe(readFileSync(resolve(__dirname, '../../db/rollbacks/0017_nfe_xml_autorizado.down.sql'), 'utf8'));
      } finally {
        conexao.release();
      }
      expect((await outro.sql`select to_regclass('nfe_xml_autorizados')::text a`)[0]).toEqual({ a: null });
      expect(await outro.sql`select proname from pg_proc where proname like 'nfe_xml%'`).toEqual([]);
      expect(await outro.sql`select count(*)::int n from information_schema.columns where table_name = 'nfe_documentos'`).toEqual(antes);
    } finally {
      await outro.encerrar();
    }
  }, 120_000);
});
