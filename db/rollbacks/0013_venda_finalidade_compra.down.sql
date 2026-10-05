-- Rollback da 0013 (finalidade da compra). Apaga as finalidades já
-- preenchidas nas vendas; `parcelas` NÃO é removida (existia em produção antes
-- da 0013). Depois de rodar: remover a linha da 0013 em
-- drizzle.__drizzle_migrations, a entrada do _journal.json e o 0013_snapshot.json.
BEGIN;
ALTER TABLE "vendas" DROP COLUMN IF EXISTS "finalidade_compra";
DROP TYPE IF EXISTS "public"."finalidade_compra";
COMMIT;
