-- Integração NF-e (modelo 55) via Notaas — Parte 2, etapa E1: estrutura de
-- emissão e idempotência em nfe_documentos.
--
-- Mexe SOMENTE em nfe_documentos. As travas da Parte 1 (CHECKs
-- *_trava_homologacao, RLS, REVOKE de anon/authenticated) não são tocadas.
-- Rollback: db/rollbacks/0012_nfe_emissao_idempotencia.down.sql.
--
-- A Notaas não aceita chave de idempotência em POST /nfe/emitir, então a
-- garantia de "no máximo uma NF-e por venda" é toda do banco:
--   - nfe_documentos_origem_ativa_idx: um só documento por origem em
--     submitting/queued/processing/issued. Uma nota issued bloqueia qualquer
--     outra para a mesma venda;
--   - chave_idempotencia (gerada, única) = venda:<origem_id>:t<tentativa>. É
--     interna; não vai para a Notaas;
--   - nova tentativa só depois de error, em linha nova apontando para a anterior
--     (documento_anterior_id, único: a cadeia é linear). O trigger no fim do
--     arquivo cobre o que CHECK não alcança (regras entre linhas e histórico
--     imutável).
--
-- Observação: o drizzle-kit também emitiu `ALTER TABLE contas_pagar ALTER
-- COLUMN categoria SET DEFAULT 'Fornecedor / Peças'` (drift do commit 383fc59,
-- sem relação com o fiscal). A linha foi retirada daqui e o 0012_snapshot.json
-- mantém o default antigo ('Fornecedor'), como na 0011.

-- origem_tipo entra NOT NULL sem default: com linhas na tabela o ADD COLUMN
-- falharia no meio. Parar antes, com mensagem clara. Em 27/09/2026 a tabela
-- estava vazia em produção (nenhuma NF-e emitida).
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM "nfe_documentos") THEN
		RAISE EXCEPTION '0012: nfe_documentos precisa estar vazia (as colunas novas não têm como ser preenchidas para linhas antigas)';
	END IF;
END $$;--> statement-breakpoint
ALTER TABLE "nfe_documentos" DROP CONSTRAINT "nfe_documentos_status_check";--> statement-breakpoint
ALTER TABLE "nfe_documentos" ALTER COLUMN "origem_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "nfe_documentos" ALTER COLUMN "status" SET DEFAULT 'submitting';--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD COLUMN "origem_tipo" text NOT NULL;--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD COLUMN "tentativa" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD COLUMN "chave_idempotencia" text GENERATED ALWAYS AS ("origem_tipo" || ':' || "origem_id"::text || ':t' || "tentativa"::text) STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD COLUMN "documento_anterior_id" uuid;--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD COLUMN "snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD COLUMN "payload_hash" text;--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD COLUMN "envio_iniciado_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD COLUMN "envio_processando_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD COLUMN "envio_incerto" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD COLUMN "status_consultado_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD COLUMN "solicitado_por" text;--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD CONSTRAINT "nfe_documentos_documento_anterior_id_nfe_documentos_id_fk" FOREIGN KEY ("documento_anterior_id") REFERENCES "public"."nfe_documentos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "nfe_documentos_origem_ativa_idx" ON "nfe_documentos" USING btree ("origem_tipo","origem_id") WHERE "nfe_documentos"."status" IN ('submitting', 'queued', 'processing', 'issued');--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD CONSTRAINT "nfe_documentos_chave_idempotencia_unique" UNIQUE("chave_idempotencia");--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD CONSTRAINT "nfe_documentos_documento_anterior_id_unique" UNIQUE("documento_anterior_id");--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD CONSTRAINT "nfe_documentos_origem_tipo_check" CHECK ("nfe_documentos"."origem_tipo" IN ('venda'));--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD CONSTRAINT "nfe_documentos_tentativa_check" CHECK ("nfe_documentos"."tentativa" >= 1 AND ("nfe_documentos"."tentativa" = 1) = ("nfe_documentos"."documento_anterior_id" IS NULL));--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD CONSTRAINT "nfe_documentos_anterior_check" CHECK ("nfe_documentos"."documento_anterior_id" <> "nfe_documentos"."id");--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD CONSTRAINT "nfe_documentos_payload_hash_check" CHECK ("nfe_documentos"."payload_hash" ~ '^[0-9a-f]{64}$');--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD CONSTRAINT "nfe_documentos_envio_payload_check" CHECK ("nfe_documentos"."envio_iniciado_em" IS NULL OR ("nfe_documentos"."payload_envio" IS NOT NULL AND "nfe_documentos"."payload_hash" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD CONSTRAINT "nfe_documentos_envio_incerto_check" CHECK (NOT "nfe_documentos"."envio_incerto" OR "nfe_documentos"."envio_iniciado_em" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD CONSTRAINT "nfe_documentos_envio_processando_check" CHECK ("nfe_documentos"."envio_processando_em" IS NULL OR ("nfe_documentos"."envio_iniciado_em" IS NOT NULL AND "nfe_documentos"."status" = 'submitting' AND "nfe_documentos"."invoice_id" IS NULL AND NOT "nfe_documentos"."envio_incerto"));--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD CONSTRAINT "nfe_documentos_invoice_envio_check" CHECK ("nfe_documentos"."invoice_id" IS NULL OR "nfe_documentos"."envio_iniciado_em" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD CONSTRAINT "nfe_documentos_status_invoice_check" CHECK ("nfe_documentos"."status" NOT IN ('queued', 'processing', 'issued', 'cancelled', 'inutilized') OR "nfe_documentos"."invoice_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD CONSTRAINT "nfe_documentos_status_check" CHECK ("nfe_documentos"."status" IN ('submitting', 'queued', 'processing', 'issued', 'error', 'cancelled', 'inutilized'));--> statement-breakpoint

-- ─── A partir daqui é SQL escrito à mão ─────────────────────────────────────

-- Histórico das tentativas. Fica fora do schema Drizzle (o drizzle-kit não
-- descreve trigger), como as travas de homologação da 0011.
--
-- INSERT: todo documento nasce em `submitting`, sem envio e sem invoiceId — o
--   envio só começa pelo UPDATE atômico de envio_iniciado_em. Uma tentativa
--   N > 1 exige que a anterior seja da mesma origem, seja a tentativa N - 1 e
--   tenha terminado em `error`. A anterior é travada (FOR UPDATE) para que ela
--   não mude de estado enquanto a nova nasce.
-- UPDATE: origem, tentativa, cadeia, ambiente, modelo, autor e criação nunca
--   mudam; snapshot, payload_envio, payload_hash, envio_iniciado_em e
--   invoice_id são gravados uma vez só. Nada volta para `submitting`, e uma
--   nota `issued` só pode passar a `cancelled`.
--   envio_processando_em (trava da Edge) é adquirido uma vez e só é liberado
--   junto com um resultado: invoiceId, status fora de submitting ou
--   envio_incerto. Não há liberação "a seco" nem expiração: marcador
--   abandonado bloqueia o documento até conciliação. Pelo mesmo motivo,
--   envio_incerto só volta a false quando o documento sai de submitting ou
--   recebe invoiceId — senão o envio ficaria liberado de novo.
-- DELETE: documento que já foi (ou pode ter sido) enviado à Notaas não é
--   apagado.
CREATE FUNCTION "nfe_documentos_protege_historico"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = public
AS $$
DECLARE
	anterior "nfe_documentos"%ROWTYPE;
BEGIN
	IF TG_OP = 'DELETE' THEN
		IF OLD."envio_iniciado_em" IS NOT NULL OR OLD."invoice_id" IS NOT NULL THEN
			RAISE EXCEPTION 'nfe_documentos: documento % já foi enviado à Notaas e não pode ser apagado', OLD."id"
				USING ERRCODE = 'check_violation';
		END IF;
		RETURN OLD;
	END IF;

	IF TG_OP = 'INSERT' THEN
		IF NEW."status" <> 'submitting' OR NEW."envio_iniciado_em" IS NOT NULL
			OR NEW."envio_processando_em" IS NOT NULL
			OR NEW."invoice_id" IS NOT NULL OR NEW."envio_incerto" THEN
			RAISE EXCEPTION 'nfe_documentos: documento novo nasce em submitting, sem envio iniciado e sem invoice_id'
				USING ERRCODE = 'check_violation';
		END IF;

		IF NEW."documento_anterior_id" IS NOT NULL THEN
			SELECT * INTO anterior FROM "nfe_documentos"
			 WHERE "id" = NEW."documento_anterior_id"
			   FOR UPDATE;
			IF NOT FOUND THEN
				RAISE EXCEPTION 'nfe_documentos: tentativa anterior % não existe', NEW."documento_anterior_id"
					USING ERRCODE = 'foreign_key_violation';
			END IF;
			IF anterior."origem_tipo" <> NEW."origem_tipo" OR anterior."origem_id" <> NEW."origem_id" THEN
				RAISE EXCEPTION 'nfe_documentos: tentativa anterior é de outra origem'
					USING ERRCODE = 'check_violation';
			END IF;
			IF anterior."tentativa" <> NEW."tentativa" - 1 THEN
				RAISE EXCEPTION 'nfe_documentos: tentativa % não segue a anterior (%)', NEW."tentativa", anterior."tentativa"
					USING ERRCODE = 'check_violation';
			END IF;
			IF anterior."status" <> 'error' THEN
				RAISE EXCEPTION 'nfe_documentos: nova tentativa só depois de error (anterior está em %)', anterior."status"
					USING ERRCODE = 'check_violation';
			END IF;
		END IF;
		RETURN NEW;
	END IF;

	-- UPDATE
	IF NEW."origem_tipo" IS DISTINCT FROM OLD."origem_tipo"
		OR NEW."origem_id" IS DISTINCT FROM OLD."origem_id"
		OR NEW."tentativa" IS DISTINCT FROM OLD."tentativa"
		OR NEW."documento_anterior_id" IS DISTINCT FROM OLD."documento_anterior_id"
		OR NEW."ambiente" IS DISTINCT FROM OLD."ambiente"
		OR NEW."modelo" IS DISTINCT FROM OLD."modelo"
		OR NEW."solicitado_por" IS DISTINCT FROM OLD."solicitado_por"
		OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
		RAISE EXCEPTION 'nfe_documentos: origem, tentativa, cadeia, ambiente, modelo, autor e criação são imutáveis'
			USING ERRCODE = 'check_violation';
	END IF;

	IF (OLD."snapshot" IS NOT NULL AND NEW."snapshot" IS DISTINCT FROM OLD."snapshot")
		OR (OLD."payload_envio" IS NOT NULL AND NEW."payload_envio" IS DISTINCT FROM OLD."payload_envio")
		OR (OLD."payload_hash" IS NOT NULL AND NEW."payload_hash" IS DISTINCT FROM OLD."payload_hash")
		OR (OLD."envio_iniciado_em" IS NOT NULL AND NEW."envio_iniciado_em" IS DISTINCT FROM OLD."envio_iniciado_em")
		OR (OLD."invoice_id" IS NOT NULL AND NEW."invoice_id" IS DISTINCT FROM OLD."invoice_id") THEN
		RAISE EXCEPTION 'nfe_documentos: snapshot, payload, hash, envio_iniciado_em e invoice_id são gravados uma vez só'
			USING ERRCODE = 'check_violation';
	END IF;

	IF OLD."envio_processando_em" IS NOT NULL
		AND NEW."envio_processando_em" IS DISTINCT FROM OLD."envio_processando_em" THEN
		IF NEW."envio_processando_em" IS NOT NULL THEN
			RAISE EXCEPTION 'nfe_documentos: processamento do documento % já foi adquirido', OLD."id"
				USING ERRCODE = 'check_violation';
		END IF;
		IF NEW."status" = 'submitting' AND NEW."invoice_id" IS NULL AND NOT NEW."envio_incerto" THEN
			RAISE EXCEPTION 'nfe_documentos: processamento só é liberado com resultado (invoiceId, error ou envio incerto)'
				USING ERRCODE = 'check_violation';
		END IF;
	END IF;

	IF OLD."envio_incerto" AND NOT NEW."envio_incerto"
		AND NEW."status" = 'submitting' AND NEW."invoice_id" IS NULL THEN
		RAISE EXCEPTION 'nfe_documentos: envio incerto só é resolvido com invoiceId ou saída de submitting'
			USING ERRCODE = 'check_violation';
	END IF;

	IF NEW."status" = 'submitting' AND OLD."status" <> 'submitting' THEN
		RAISE EXCEPTION 'nfe_documentos: status não volta para submitting (estava em %)', OLD."status"
			USING ERRCODE = 'check_violation';
	END IF;

	IF OLD."status" = 'issued' AND NEW."status" NOT IN ('issued', 'cancelled') THEN
		RAISE EXCEPTION 'nfe_documentos: nota autorizada só pode passar a cancelled (pedido: %)', NEW."status"
			USING ERRCODE = 'check_violation';
	END IF;

	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "nfe_documentos_protege_historico"
	BEFORE INSERT OR UPDATE OR DELETE ON "nfe_documentos"
	FOR EACH ROW EXECUTE FUNCTION "nfe_documentos_protege_historico"();
