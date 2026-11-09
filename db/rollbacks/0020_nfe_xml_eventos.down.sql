-- Rollback da 0020_nfe_xml_eventos. Rodar manualmente, com backup feito
-- antes, e remover a entrada 0020 de drizzle.__drizzle_migrations na mesma
-- transação.
--
-- ATENÇÃO: apagar nfe_xml_eventos APAGA OS XMLs DE CANCELAMENTO GUARDADOS
-- (em produção, documentos fiscais com guarda legal). Antes de rodar, guarde
-- um pg_dump só desta tabela:
--   pg_dump -Fc -t nfe_xml_eventos "$DATABASE_URL" > xml-eventos-antes-rollback.dump
--
-- A função nfe_xml_somente_insercao é da 0017 e FICA. Os triggers de
-- imutabilidade (que recusam TRUNCATE) caem ANTES do DROP TABLE.
BEGIN;
DROP TRIGGER IF EXISTS "nfe_xml_eventos_confere_documento" ON "nfe_xml_eventos";
DROP TRIGGER IF EXISTS "nfe_xml_eventos_sem_truncate" ON "nfe_xml_eventos";
DROP TRIGGER IF EXISTS "nfe_xml_eventos_imutavel" ON "nfe_xml_eventos";
DROP TABLE IF EXISTS "nfe_xml_eventos";
DROP FUNCTION IF EXISTS "nfe_xml_eventos_confere_documento"();
COMMIT;
