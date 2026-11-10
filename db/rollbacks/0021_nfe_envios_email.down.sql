-- Rollback da 0021_nfe_envios_email. Rodar manualmente, com backup feito
-- antes, e remover a entrada 0021 de drizzle.__drizzle_migrations na mesma
-- transação.
--
-- ATENÇÃO: apagar nfe_envios_email APAGA O COMPROVANTE DAS ENTREGAS AO
-- CLIENTE. Antes de rodar, guarde um pg_dump só desta tabela:
--   pg_dump -Fc -t nfe_envios_email "$DATABASE_URL" > envios-email-antes-rollback.dump
--
-- O gatilho de ciclo de vida (que recusa DELETE/TRUNCATE) cai antes do DROP.
BEGIN;
DROP TRIGGER IF EXISTS "nfe_envios_email_sem_truncate" ON "nfe_envios_email";
DROP TRIGGER IF EXISTS "nfe_envios_email_ciclo" ON "nfe_envios_email";
DROP TABLE IF EXISTS "nfe_envios_email";
DROP FUNCTION IF EXISTS "nfe_envios_email_ciclo"();
COMMIT;
