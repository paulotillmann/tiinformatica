-- Reverte db/migrations/0011_fiscal_nfe_notaas.sql.
--
-- NÃO é lido pelo drizzle-kit: rodar à mão e, em seguida, remover a linha da
-- 0011 de drizzle.__drizzle_migrations, a entrada do _journal.json e o
-- 0011_snapshot.json. Apaga TODOS os dados fiscais — conferir antes se
-- nfe_documentos está vazia (a partir da Parte 2 ela guarda notas emitidas).
--
-- Os CHECKs, índices, FK, RLS e travas de homologação somem junto com as
-- tabelas; não precisam de DROP próprio.

BEGIN;

DELETE FROM "perfil_permissoes"
 WHERE "tela_id" IN (SELECT "id" FROM "telas_sistema" WHERE "slug" = 'CONFIGURACOES-FISCAIS');

DELETE FROM "telas_sistema" WHERE "slug" = 'CONFIGURACOES-FISCAIS';

DROP TABLE IF EXISTS "nfe_eventos";
DROP TABLE IF EXISTS "nfe_documentos";
DROP TABLE IF EXISTS "fiscal_configuracoes";

COMMIT;
