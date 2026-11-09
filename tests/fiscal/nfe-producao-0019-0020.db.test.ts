// @vitest-environment node
//
// Etapa 9 — migrations 0019 (liberação controlada de produção) e 0020 (XML de
// evento) num Postgres DESCARTÁVEL com todas as migrations:
//   0019  as travas "só homologação" da 0011 saíram; documento nasce no
//         ambiente da configuração ativa; trocar o ambiente só sem NF-e em
//         andamento, e a troca zera a validação; rollback só sem produção;
//   0020  nfe_xml_eventos: só inserção, só de nota cancelada, mesmo ambiente,
//         hash conferido pelo banco; rollback na ordem inversa.
//
// Exige NFE_TEST_DATABASE_URL local; sem ela, é pulado.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { criarBancoDescartavel, temBancoDescartavel, type BancoDescartavel } from '../helpers/banco-descartavel';
import { seedFiscal } from '../helpers/fixture-venda';

const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const rollback = (nome: string) => readFileSync(resolve(__dirname, `../../db/rollbacks/${nome}.down.sql`), 'utf8');

describe.skipIf(!temBancoDescartavel)('Etapa 9 — migrations 0019 e 0020', { timeout: 60_000 }, () => {
  let banco: BancoDescartavel;
  let seq = 0;

  const ambienteAtivo = async (ambiente: 'homologacao' | 'producao') =>
    banco.sql`update fiscal_configuracoes set ambiente = ${ambiente} where ativo = true`;

  /** Documento pelo caminho normal (submitting → status pedido) sob os gatilhos. */
  async function documento(ambiente: 'homologacao' | 'producao', status: 'submitting' | 'issued' | 'cancelled' = 'issued') {
    const id = randomUUID();
    const n = ++seq;
    await banco.sql`insert into nfe_documentos (id, origem_tipo, origem_id, ambiente) values (${id}, 'venda', ${randomUUID()}, ${ambiente})`;
    if (status === 'submitting') return id;
    await banco.sql`update nfe_documentos set payload_envio = '{}'::jsonb, payload_hash = ${sha(`p-${id}`)}, envio_iniciado_em = now() where id = ${id}`;
    await banco.sql`update nfe_documentos set status = 'issued', invoice_id = ${`inv-${id}`}, numero = ${n}, serie = 1,
      chave_acesso = ${String(n).padStart(44, '8')}, protocolo = ${`1312600000${n}`}, emitida_em = now() where id = ${id}`;
    if (status === 'cancelled') await banco.sql`update nfe_documentos set status = 'cancelled' where id = ${id}`;
    return id;
  }

  beforeAll(async () => {
    banco = await criarBancoDescartavel();
    await seedFiscal(banco.db, banco.sql);
  }, 120_000);
  afterAll(async () => banco?.encerrar(), 60_000);

  describe('0019', () => {
    it('as travas *_trava_homologacao da 0011 não existem mais; os gatilhos novos, sim', async () => {
      expect(await banco.sql`select conname from pg_constraint where conname like '%trava_homologacao'`).toEqual([]);
      const trg = await banco.sql`select tgname from pg_trigger where tgname in ('nfe_documentos_ambiente_da_configuracao', 'fiscal_configuracoes_troca_ambiente') order by 1`;
      expect(trg.map((r) => r.tgname)).toEqual(['fiscal_configuracoes_troca_ambiente', 'nfe_documentos_ambiente_da_configuracao']);
    });

    it('com a configuração em homologação: documento de produção é recusado; de homologação, aceito', async () => {
      await ambienteAtivo('homologacao');
      await expect(documento('producao', 'submitting')).rejects.toThrow(/documento de produção exige a configuração fiscal ativa em produção/);
      await expect(documento('homologacao', 'submitting')).resolves.toBeTruthy();
    });

    it('trocar o ambiente com NF-e em andamento é recusado; sem andamento, troca e ZERA a validação', async () => {
      await ambienteAtivo('homologacao');
      // Há um documento em submitting do teste anterior.
      await expect(ambienteAtivo('producao')).rejects.toThrow(/ambiente não muda com NF-e em andamento/);
      await banco.sql`update nfe_documentos set status = 'error' where status = 'submitting'`;

      await banco.sql`update fiscal_configuracoes set configuracao_validada = true, validada_em = now() where ativo`;
      await ambienteAtivo('producao');
      const [cfg] = await banco.sql`select ambiente, configuracao_validada, validada_em from fiscal_configuracoes where ativo`;
      expect(cfg).toMatchObject({ ambiente: 'producao', configuracao_validada: false, validada_em: null });

      // Outras gravações (sem trocar o ambiente) não mexem na validação.
      await banco.sql`update fiscal_configuracoes set configuracao_validada = true, validada_em = now() where ativo`;
      await banco.sql`update fiscal_configuracoes set ultimo_teste_em = now() where ativo`;
      expect((await banco.sql`select configuracao_validada from fiscal_configuracoes where ativo`)[0].configuracao_validada).toBe(true);
    });

    it('com a configuração em produção: documento de produção é aceito; de homologação, recusado', async () => {
      await ambienteAtivo('producao');
      const id = await documento('producao');
      expect((await banco.sql`select ambiente, status from nfe_documentos where id = ${id}`)[0]).toEqual({ ambiente: 'producao', status: 'issued' });
      await expect(documento('homologacao', 'submitting')).rejects.toThrow(/documento de homologação com a configuração fiscal ativa em produção/);
    });

    it('o ambiente de um documento continua imutável (0012)', async () => {
      await ambienteAtivo('producao');
      const id = await documento('producao');
      await expect(banco.sql`update nfe_documentos set ambiente = 'homologacao' where id = ${id}`).rejects.toThrow(/imutáveis/);
    });

    it('rollback da 0019: falha com produção no banco (por desenho); funciona num banco só de homologação', async () => {
      const conexao = await banco.sql.reserve();
      try {
        await expect(conexao.unsafe(rollback('0019_nfe_producao'))).rejects.toThrow(/trava_homologacao/);
        await conexao.unsafe('ROLLBACK');
      } finally {
        conexao.release();
      }
      // Nada mudou: os gatilhos seguem lá.
      expect(await banco.sql`select 1 from pg_trigger where tgname = 'nfe_documentos_ambiente_da_configuracao'`).toHaveLength(1);

      const outro = await criarBancoDescartavel();
      try {
        const c = await outro.sql.reserve();
        try {
          await c.unsafe(rollback('0020_nfe_xml_eventos'));
          await c.unsafe(rollback('0019_nfe_producao'));
        } finally {
          c.release();
        }
        expect((await outro.sql`select conname from pg_constraint where conname like '%trava_homologacao' order by 1`).map((r) => r.conname))
          .toEqual(['fiscal_configuracoes_trava_homologacao', 'nfe_documentos_trava_homologacao']);
        expect(await outro.sql`select proname from pg_proc where proname in ('nfe_documentos_ambiente_da_configuracao', 'fiscal_configuracoes_troca_ambiente')`).toEqual([]);
        expect((await outro.sql`select to_regclass('nfe_xml_eventos')::text t`)[0]).toEqual({ t: null });
        expect((await outro.sql`select to_regclass('nfe_xml_autorizados')::text t`)[0]).toEqual({ t: 'nfe_xml_autorizados' });
      } finally {
        await outro.encerrar();
      }
    }, 180_000);
  });

  describe('0020 — nfe_xml_eventos', () => {
    const XML = (n: number) => Buffer.from(`<procEventoNFe versao="1.00"><n>${n}</n></procEventoNFe>`, 'utf8');
    const grava = (documentoId: string, xml: Buffer, extra: { ambiente?: string; tipo?: string; sha?: string; protocolo?: string } = {}) =>
      banco.sql`insert into nfe_xml_eventos (documento_id, tipo, ambiente, xml, sha256, bytes, protocolo)
        values (${documentoId}, ${extra.tipo ?? 'cancelamento'}, ${extra.ambiente ?? 'producao'}, ${xml}, ${extra.sha ?? sha(xml)}, ${xml.length}, ${extra.protocolo ?? '135260000000999'})`;

    it('RLS ligado e sem privilégios para anon/authenticated', async () => {
      const [t] = await banco.sql`select relrowsecurity from pg_class where relname = 'nfe_xml_eventos'`;
      expect(t.relrowsecurity).toBe(true);
      const [p] = await banco.sql`select has_table_privilege('anon', 'nfe_xml_eventos', 'SELECT') a, has_table_privilege('authenticated', 'nfe_xml_eventos', 'INSERT') b`;
      expect(p).toEqual({ a: false, b: false });
    });

    it('só nota CANCELADA, do mesmo ambiente; um por documento e tipo; hash e protocolo conferidos pelo banco', async () => {
      await ambienteAtivo('producao');
      const autorizada = await documento('producao', 'issued');
      await expect(grava(autorizada, XML(1))).rejects.toThrow(/só é registrado para NF-e cancelada/);

      const cancelada = await documento('producao', 'cancelled');
      await expect(grava(cancelada, XML(2), { ambiente: 'homologacao' })).rejects.toThrow(/ambiente homologacao diferente do documento/);
      await expect(grava(cancelada, XML(3), { sha: 'f'.repeat(64) })).rejects.toThrow(/sha256_check/);
      await expect(grava(cancelada, XML(4), { protocolo: 'abc' })).rejects.toThrow(/protocolo_check/);
      await expect(grava(cancelada, XML(5), { tipo: 'cce' })).rejects.toThrow(/tipo_check/);
      await grava(cancelada, XML(6));
      await expect(grava(cancelada, XML(7))).rejects.toThrow(/duplicate key|nfe_xml_eventos_documento_id_tipo_pk/);
    });

    it('só inserção: UPDATE, DELETE e TRUNCATE recusados', async () => {
      await ambienteAtivo('producao');
      const cancelada = await documento('producao', 'cancelled');
      await grava(cancelada, XML(10));
      await expect(banco.sql`update nfe_xml_eventos set protocolo = '1' where documento_id = ${cancelada}`).rejects.toThrow(/imutáveis/);
      await expect(banco.sql`delete from nfe_xml_eventos where documento_id = ${cancelada}`).rejects.toThrow(/imutáveis/);
      await expect(banco.sql`truncate nfe_xml_eventos`).rejects.toThrow(/imutáveis/);
    });
  });
});
