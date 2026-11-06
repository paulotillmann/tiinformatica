-- Integração NF-e — XML autorizado (nfeProc) guardado no PRÓPRIO banco (6E.3).
--
--   nfe_xml_autorizados   bytes originais devolvidos pela Notaas + SHA-256
--                         conferido pelo banco. Um por documento. Entra em
--                         todo pg_dump (o backup do banco leva os XMLs junto).
--
-- SÓ INSERÇÃO: triggers recusam UPDATE, DELETE e TRUNCATE (nem a service role
-- passa). RLS ligado sem políticas e sem privilégio para anon/authenticated:
-- só o backend acessa.
--
-- Conferir os XMLs depois de restaurar um backup (tem de dar 0):
--   select count(*) from nfe_xml_autorizados
--    where encode(sha256(xml), 'hex') <> sha256 or octet_length(xml) <> bytes;
--
-- Só ADICIONA: nfe_documentos não ganha coluna nem trigger; nenhuma linha
-- existente muda. Sem Supabase Storage e sem cópia externa.
-- Rollback: db/rollbacks/0017_nfe_xml_autorizado.down.sql.
CREATE TABLE "nfe_xml_autorizados" (
	"documento_id" uuid PRIMARY KEY NOT NULL,
	"ambiente" text NOT NULL,
	"xml" bytea NOT NULL,
	"sha256" text NOT NULL,
	"bytes" integer NOT NULL,
	"origem" text DEFAULT 'notaas' NOT NULL,
	"obtido_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "nfe_xml_autorizados_sha256_unique" UNIQUE("sha256"),
	CONSTRAINT "nfe_xml_autorizados_ambiente_check" CHECK ("nfe_xml_autorizados"."ambiente" IN ('homologacao', 'producao')),
	CONSTRAINT "nfe_xml_autorizados_origem_check" CHECK ("nfe_xml_autorizados"."origem" IN ('notaas')),
	CONSTRAINT "nfe_xml_autorizados_bytes_check" CHECK ("nfe_xml_autorizados"."bytes" = octet_length("nfe_xml_autorizados"."xml") AND "nfe_xml_autorizados"."bytes" BETWEEN 1 AND 5000000),
	CONSTRAINT "nfe_xml_autorizados_sha256_check" CHECK ("nfe_xml_autorizados"."sha256" = encode(sha256("nfe_xml_autorizados"."xml"), 'hex'))
);
--> statement-breakpoint
ALTER TABLE "nfe_xml_autorizados" ADD CONSTRAINT "nfe_xml_autorizados_documento_id_nfe_documentos_id_fk" FOREIGN KEY ("documento_id") REFERENCES "public"."nfe_documentos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- ── Só inserção (fora do Drizzle, como o trigger de histórico) ──────────────
CREATE OR REPLACE FUNCTION "nfe_xml_somente_insercao"() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
	RAISE EXCEPTION '%: registros do XML autorizado são imutáveis (% recusado)', TG_TABLE_NAME, TG_OP
		USING ERRCODE = 'check_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "nfe_xml_autorizados_imutavel" BEFORE UPDATE OR DELETE ON "nfe_xml_autorizados"
	FOR EACH ROW EXECUTE FUNCTION "nfe_xml_somente_insercao"();--> statement-breakpoint
CREATE TRIGGER "nfe_xml_autorizados_sem_truncate" BEFORE TRUNCATE ON "nfe_xml_autorizados"
	FOR EACH STATEMENT EXECUTE FUNCTION "nfe_xml_somente_insercao"();--> statement-breakpoint
-- ── O XML só entra para NF-e com resultado da Notaas que tem XML ────────────
-- issued/cancelled, com invoice_id e chave, e do MESMO ambiente do documento.
CREATE OR REPLACE FUNCTION "nfe_xml_autorizados_confere_documento"() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
	doc "nfe_documentos"%ROWTYPE;
BEGIN
	SELECT * INTO doc FROM "nfe_documentos" WHERE "id" = NEW."documento_id" FOR SHARE;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'nfe_xml_autorizados: documento % não existe', NEW."documento_id" USING ERRCODE = 'foreign_key_violation';
	END IF;
	IF doc."status" NOT IN ('issued', 'cancelled') OR doc."invoice_id" IS NULL OR doc."chave_acesso" IS NULL THEN
		RAISE EXCEPTION 'nfe_xml_autorizados: XML só é registrado para NF-e autorizada ou cancelada, com invoice_id e chave (documento %)', doc."id"
			USING ERRCODE = 'check_violation';
	END IF;
	IF NEW."ambiente" <> doc."ambiente" THEN
		RAISE EXCEPTION 'nfe_xml_autorizados: ambiente % diferente do documento (%)', NEW."ambiente", doc."ambiente"
			USING ERRCODE = 'check_violation';
	END IF;
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "nfe_xml_autorizados_confere_documento" BEFORE INSERT ON "nfe_xml_autorizados"
	FOR EACH ROW EXECUTE FUNCTION "nfe_xml_autorizados_confere_documento"();--> statement-breakpoint
-- ── Só o backend ────────────────────────────────────────────────────────────
ALTER TABLE "nfe_xml_autorizados" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
		REVOKE ALL ON "nfe_xml_autorizados" FROM anon;
	END IF;
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
		REVOKE ALL ON "nfe_xml_autorizados" FROM authenticated;
	END IF;
END $$;
