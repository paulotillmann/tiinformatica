-- Reverte db/migrations/0012_nfe_emissao_idempotencia.sql.
--
-- NÃO é lido pelo drizzle-kit: rodar à mão e, em seguida, remover a linha da
-- 0012 de drizzle.__drizzle_migrations, a entrada do _journal.json e o
-- 0012_snapshot.json.
--
-- Recusa rodar se nfe_documentos tiver qualquer linha: derrubar snapshot,
-- payload_hash, cadeia de tentativas e envio_iniciado_em apagaria o histórico
-- das emissões, e o CHECK de status antigo nem aceitaria `submitting`. Com
-- dados, a reversão é uma decisão à parte, não este script.
--
-- As travas da Parte 1 (nfe_documentos_trava_homologacao, RLS, REVOKE) não
-- são tocadas.

BEGIN;

DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM "nfe_documentos") THEN
		RAISE EXCEPTION 'rollback 0012: nfe_documentos tem dados; reverter apagaria o histórico das emissões';
	END IF;
END $$;

DROP TRIGGER IF EXISTS "nfe_documentos_protege_historico" ON "nfe_documentos";
DROP FUNCTION IF EXISTS "nfe_documentos_protege_historico"();

DROP INDEX IF EXISTS "nfe_documentos_origem_ativa_idx";

ALTER TABLE "nfe_documentos"
	DROP CONSTRAINT IF EXISTS "nfe_documentos_status_check",
	DROP CONSTRAINT IF EXISTS "nfe_documentos_status_invoice_check",
	DROP CONSTRAINT IF EXISTS "nfe_documentos_invoice_envio_check",
	DROP CONSTRAINT IF EXISTS "nfe_documentos_envio_processando_check",
	DROP CONSTRAINT IF EXISTS "nfe_documentos_envio_incerto_check",
	DROP CONSTRAINT IF EXISTS "nfe_documentos_envio_payload_check",
	DROP CONSTRAINT IF EXISTS "nfe_documentos_payload_hash_check",
	DROP CONSTRAINT IF EXISTS "nfe_documentos_anterior_check",
	DROP CONSTRAINT IF EXISTS "nfe_documentos_tentativa_check",
	DROP CONSTRAINT IF EXISTS "nfe_documentos_origem_tipo_check",
	DROP CONSTRAINT IF EXISTS "nfe_documentos_documento_anterior_id_unique",
	DROP CONSTRAINT IF EXISTS "nfe_documentos_chave_idempotencia_unique",
	DROP CONSTRAINT IF EXISTS "nfe_documentos_documento_anterior_id_nfe_documentos_id_fk";

-- A coluna gerada sai antes das colunas que ela lê.
ALTER TABLE "nfe_documentos"
	DROP COLUMN IF EXISTS "chave_idempotencia",
	DROP COLUMN IF EXISTS "solicitado_por",
	DROP COLUMN IF EXISTS "status_consultado_em",
	DROP COLUMN IF EXISTS "envio_incerto",
	DROP COLUMN IF EXISTS "envio_processando_em",
	DROP COLUMN IF EXISTS "envio_iniciado_em",
	DROP COLUMN IF EXISTS "payload_hash",
	DROP COLUMN IF EXISTS "snapshot",
	DROP COLUMN IF EXISTS "documento_anterior_id",
	DROP COLUMN IF EXISTS "tentativa",
	DROP COLUMN IF EXISTS "origem_tipo";

ALTER TABLE "nfe_documentos" ALTER COLUMN "status" SET DEFAULT 'queued';
ALTER TABLE "nfe_documentos" ALTER COLUMN "origem_id" DROP NOT NULL;
ALTER TABLE "nfe_documentos" ADD CONSTRAINT "nfe_documentos_status_check"
	CHECK ("nfe_documentos"."status" IN ('queued', 'processing', 'issued', 'error', 'cancelled', 'inutilized'));

COMMIT;
