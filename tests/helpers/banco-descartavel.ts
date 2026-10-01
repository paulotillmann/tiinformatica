// Banco PostgreSQL DESCARTÁVEL para testes que precisam da estrutura real
// (migrations 0000→0012, triggers, índices parciais, concorrência).
//
// Só roda quando NFE_TEST_DATABASE_URL aponta para um servidor LOCAL; sem a
// variável, os testes que usam este helper são pulados. Hosts remotos são
// recusados: não há como apontar isto para o Supabase por engano.
//
// Cada chamada cria um banco novo (nfe_teste_<aleatório>) no servidor da URL,
// aplica as migrations pelo migrator do Drizzle (o mesmo de `db:migrate`) e o
// apaga no fim. Stubs cobrem o que só existe no Supabase (pg_net, pg_cron,
// Vault) e as duas tabelas que nenhuma migration cria (contas_pagar,
// contas_receber — criadas antes do baseline).
//
// Exemplo (Postgres local qualquer, versão 17 como a produção):
//   NFE_TEST_DATABASE_URL=postgres://postgres:senha@127.0.0.1:5432/postgres pnpm vitest run tests/fiscal

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import * as schema from '@/db/schema';

export const URL_TESTE = process.env.NFE_TEST_DATABASE_URL ?? '';
export const temBancoDescartavel = URL_TESTE !== '';

const HOSTS_LOCAIS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export interface BancoDescartavel {
  /** URL do banco criado (para abrir um segundo pool, como outra instância do servidor). */
  url: string;
  db: PostgresJsDatabase<typeof schema>;
  sql: postgres.Sql;
  encerrar(): Promise<void>;
}

function exigeUrlLocal(): URL {
  const url = new URL(URL_TESTE);
  if (!HOSTS_LOCAIS.has(url.hostname)) {
    throw new Error(`NFE_TEST_DATABASE_URL precisa ser local (recebido host "${url.hostname}"). Testes nunca rodam em banco remoto.`);
  }
  return url;
}

function migrationsComStubs(): string {
  const dir = mkdtempSync(join(tmpdir(), 'nfe-mig-'));
  cpSync(resolve(__dirname, '../../db/migrations'), dir, { recursive: true });
  for (const f of ['0002_gatilho_notifica_nova_os.sql', '0005_lembrete_agenda.sql']) {
    const p = join(dir, f);
    writeFileSync(p, readFileSync(p, 'utf8').replace(/^CREATE EXTENSION IF NOT EXISTS pg_(net|cron).*$/gm, '-- (stub de teste)'));
  }
  return dir;
}

const STUBS = `
  -- Roles são do cluster, não do banco: arquivos de teste em paralelo criam
  -- bancos ao mesmo tempo e podem disputar o CREATE ROLE.
  DO $$ BEGIN
    BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END;
    BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END;
  END $$;
  CREATE SCHEMA extensions; CREATE SCHEMA net; CREATE SCHEMA vault; CREATE SCHEMA cron;
  CREATE FUNCTION net.http_post(url text, body jsonb, headers jsonb, timeout_milliseconds int) RETURNS bigint LANGUAGE sql AS 'select 1::bigint';
  CREATE VIEW vault.decrypted_secrets AS SELECT ''::text AS name, ''::text AS decrypted_secret WHERE false;
  CREATE FUNCTION cron.schedule(a text, b text, c text) RETURNS bigint LANGUAGE sql AS 'select 1::bigint';
  CREATE FUNCTION cron.unschedule(a text) RETURNS boolean LANGUAGE sql AS 'select true';
  CREATE TABLE public.contas_pagar (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), categoria text DEFAULT 'Fornecedor');
  CREATE TABLE public.contas_receber (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
`;

export async function criarBancoDescartavel(): Promise<BancoDescartavel> {
  const base = exigeUrlLocal();
  const nome = `nfe_teste_${randomBytes(6).toString('hex')}`;

  const admin = postgres(base.toString(), { max: 1, onnotice: () => {} });
  await admin.unsafe(`CREATE DATABASE ${nome}`);
  await admin.end();

  const url = new URL(base.toString());
  url.pathname = `/${nome}`;
  const sql = postgres(url.toString(), { max: 20, onnotice: () => {} });
  await sql.unsafe(STUBS);
  const db = drizzle(sql, { schema });
  const dir = migrationsComStubs();
  try {
    await migrate(db, { migrationsFolder: dir });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  return {
    url: url.toString(),
    db,
    sql,
    async encerrar() {
      await sql.end({ timeout: 5 });
      const adm = postgres(base.toString(), { max: 1, onnotice: () => {} });
      await adm.unsafe(`DROP DATABASE IF EXISTS ${nome} WITH (FORCE)`);
      await adm.end();
    },
  };
}
