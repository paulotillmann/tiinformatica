-- Rollback da 0017_nfe_xml_autorizado. Rodar manualmente, com backup feito
-- antes, e remover a entrada 0017 de drizzle.__drizzle_migrations na mesma
-- transação.
--
-- ATENÇÃO: apagar nfe_xml_autorizados APAGA OS XMLs AUTORIZADOS GUARDADOS
-- (documentos fiscais; guarda legal de 5 anos). Antes de rodar, guarde um
-- pg_dump só desta tabela:
--   pg_dump -Fc -t nfe_xml_autorizados "$DATABASE_URL" > xml-antes-rollback.dump
--
-- A tabela é só inserção: os triggers de imutabilidade (que recusam TRUNCATE)
-- caem ANTES do DROP TABLE, nesta ordem.
BEGIN;
DROP TRIGGER IF EXISTS "nfe_xml_autorizados_confere_documento" ON "nfe_xml_autorizados";
DROP TRIGGER IF EXISTS "nfe_xml_autorizados_sem_truncate" ON "nfe_xml_autorizados";
DROP TRIGGER IF EXISTS "nfe_xml_autorizados_imutavel" ON "nfe_xml_autorizados";
DROP TABLE IF EXISTS "nfe_xml_autorizados";
DROP FUNCTION IF EXISTS "nfe_xml_autorizados_confere_documento"();
DROP FUNCTION IF EXISTS "nfe_xml_somente_insercao"();
COMMIT;
