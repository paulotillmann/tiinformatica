-- Rollback da 0016 (tp_amb). Perde o tpAmb já gravado (a informação continua
-- recuperável por nova consulta de status). Depois de rodar: remover a linha
-- da 0016 em drizzle.__drizzle_migrations, a entrada do _journal.json e o
-- 0016_snapshot.json.
BEGIN;
ALTER TABLE "nfe_documentos" DROP CONSTRAINT IF EXISTS "nfe_documentos_tp_amb_check";
ALTER TABLE "nfe_documentos" DROP COLUMN IF EXISTS "tp_amb";
COMMIT;
