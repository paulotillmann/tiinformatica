-- Integração NF-e — entrega ao destinatário por e-mail (Etapa 8).
--
--   nfe_envios_email   um registro por envio: para quem, com que cópia, quais
--                      arquivos (nome, hash, tamanho), quando, por quem e o
--                      resultado do servidor de e-mail. É o comprovante da
--                      obrigação de entregar o XML ao destinatário.
--
-- Ciclo de vida, garantido por gatilho:
--   - nasce em 'enviando' (a Edge grava ANTES de falar com o servidor SMTP);
--   - muda UMA vez para 'enviado', 'recusado' ou 'incerto', com concluido_em;
--     nada mais muda depois disso; DELETE e TRUNCATE são recusados;
--   - só um envio 'enviando' por documento (índice único parcial): dois
--     cliques não viram dois envios simultâneos;
--   - só para NF-e autorizada ou cancelada, com invoice_id e chave.
--
-- RLS ligado sem políticas e sem privilégio para anon/authenticated.
-- Só ADICIONA: nenhuma linha existente muda.
-- Rollback: db/rollbacks/0021_nfe_envios_email.down.sql.
CREATE TABLE "nfe_envios_email" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"documento_id" uuid NOT NULL,
	"tipo" text NOT NULL,
	"destinatario" text NOT NULL,
	"copia" text,
	"anexos" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'enviando' NOT NULL,
	"message_id" text,
	"resposta" text,
	"solicitado_por" text NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"concluido_em" timestamp with time zone,
	CONSTRAINT "nfe_envios_email_tipo_check" CHECK ("nfe_envios_email"."tipo" IN ('autorizacao', 'cancelamento')),
	CONSTRAINT "nfe_envios_email_status_check" CHECK ("nfe_envios_email"."status" IN ('enviando', 'enviado', 'recusado', 'incerto')),
	CONSTRAINT "nfe_envios_email_destinatario_check" CHECK (char_length("nfe_envios_email"."destinatario") BETWEEN 6 AND 254 AND "nfe_envios_email"."destinatario" ~ '^[^[:space:]@]+@[^[:space:]@]+$'),
	CONSTRAINT "nfe_envios_email_copia_check" CHECK ("nfe_envios_email"."copia" IS NULL OR (char_length("nfe_envios_email"."copia") BETWEEN 6 AND 254 AND "nfe_envios_email"."copia" ~ '^[^[:space:]@]+@[^[:space:]@]+$')),
	CONSTRAINT "nfe_envios_email_conclusao_check" CHECK (("nfe_envios_email"."status" = 'enviando') = ("nfe_envios_email"."concluido_em" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "nfe_envios_email" ADD CONSTRAINT "nfe_envios_email_documento_id_nfe_documentos_id_fk" FOREIGN KEY ("documento_id") REFERENCES "public"."nfe_documentos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "nfe_envios_email_documento_idx" ON "nfe_envios_email" USING btree ("documento_id","criado_em");--> statement-breakpoint
CREATE UNIQUE INDEX "nfe_envios_email_um_em_andamento_idx" ON "nfe_envios_email" USING btree ("documento_id") WHERE "nfe_envios_email"."status" = 'enviando';--> statement-breakpoint
-- ── Ciclo de vida (fora do Drizzle, como os demais gatilhos fiscais) ────────
CREATE OR REPLACE FUNCTION "nfe_envios_email_ciclo"() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
	doc "nfe_documentos"%ROWTYPE;
BEGIN
	IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
		RAISE EXCEPTION 'nfe_envios_email: registros de envio são permanentes (% recusado)', TG_OP USING ERRCODE = 'check_violation';
	END IF;
	IF TG_OP = 'INSERT' THEN
		IF NEW."status" <> 'enviando' OR NEW."concluido_em" IS NOT NULL OR NEW."message_id" IS NOT NULL THEN
			RAISE EXCEPTION 'nfe_envios_email: envio nasce em enviando, sem resultado' USING ERRCODE = 'check_violation';
		END IF;
		SELECT * INTO doc FROM "nfe_documentos" WHERE "id" = NEW."documento_id" FOR SHARE;
		IF NOT FOUND OR doc."status" NOT IN ('issued', 'cancelled') OR doc."invoice_id" IS NULL OR doc."chave_acesso" IS NULL THEN
			RAISE EXCEPTION 'nfe_envios_email: só NF-e autorizada ou cancelada, com invoice_id e chave, é enviada' USING ERRCODE = 'check_violation';
		END IF;
		RETURN NEW;
	END IF;
	-- UPDATE: só a conclusão, uma vez.
	IF OLD."status" <> 'enviando' THEN
		RAISE EXCEPTION 'nfe_envios_email: envio já concluído não muda' USING ERRCODE = 'check_violation';
	END IF;
	IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."documento_id" IS DISTINCT FROM OLD."documento_id"
		OR NEW."tipo" IS DISTINCT FROM OLD."tipo" OR NEW."destinatario" IS DISTINCT FROM OLD."destinatario"
		OR NEW."copia" IS DISTINCT FROM OLD."copia" OR NEW."anexos" IS DISTINCT FROM OLD."anexos"
		OR NEW."solicitado_por" IS DISTINCT FROM OLD."solicitado_por" OR NEW."criado_em" IS DISTINCT FROM OLD."criado_em" THEN
		RAISE EXCEPTION 'nfe_envios_email: só o resultado do envio pode ser gravado' USING ERRCODE = 'check_violation';
	END IF;
	IF NEW."status" = 'enviando' THEN
		RAISE EXCEPTION 'nfe_envios_email: conclusão exige enviado, recusado ou incerto' USING ERRCODE = 'check_violation';
	END IF;
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "nfe_envios_email_ciclo" BEFORE INSERT OR UPDATE OR DELETE ON "nfe_envios_email"
	FOR EACH ROW EXECUTE FUNCTION "nfe_envios_email_ciclo"();--> statement-breakpoint
CREATE TRIGGER "nfe_envios_email_sem_truncate" BEFORE TRUNCATE ON "nfe_envios_email"
	FOR EACH STATEMENT EXECUTE FUNCTION "nfe_envios_email_ciclo"();--> statement-breakpoint
-- ── Só o backend ────────────────────────────────────────────────────────────
ALTER TABLE "nfe_envios_email" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
		REVOKE ALL ON "nfe_envios_email" FROM anon;
	END IF;
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
		REVOKE ALL ON "nfe_envios_email" FROM authenticated;
	END IF;
END $$;
