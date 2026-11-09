-- Integração NF-e — XML de EVENTO guardado no próprio banco (Etapa 9).
--
--   nfe_xml_eventos   bytes originais do XML do evento devolvido pela Notaas
--                     (hoje só o cancelamento: procEventoNFe, tpEvento 110111,
--                     GET /nfe/invoices/{id}/xml?type=cancel) + SHA-256
--                     conferido pelo banco + protocolo do evento. Um por
--                     documento e tipo. Em produção é documento fiscal com a
--                     mesma guarda legal do XML autorizado; entra em todo
--                     pg_dump.
--
-- Mesmas garantias de nfe_xml_autorizados (0017): SÓ INSERÇÃO (reaproveita a
-- função nfe_xml_somente_insercao), RLS ligado sem políticas e sem privilégio
-- para anon/authenticated. O INSERT só aceita evento de cancelamento de nota
-- CANCELADA, com invoice_id e chave, do MESMO ambiente do documento.
--
-- Conferir os XMLs depois de restaurar um backup (tem de dar 0):
--   select count(*) from nfe_xml_eventos
--    where encode(sha256(xml), 'hex') <> sha256 or octet_length(xml) <> bytes;
--
-- Só ADICIONA: nenhuma linha existente muda.
-- Rollback: db/rollbacks/0020_nfe_xml_eventos.down.sql.
CREATE TABLE "nfe_xml_eventos" (
	"documento_id" uuid NOT NULL,
	"tipo" text NOT NULL,
	"ambiente" text NOT NULL,
	"xml" "bytea" NOT NULL,
	"sha256" text NOT NULL,
	"bytes" integer NOT NULL,
	"protocolo" text NOT NULL,
	"origem" text DEFAULT 'notaas' NOT NULL,
	"obtido_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "nfe_xml_eventos_documento_id_tipo_pk" PRIMARY KEY("documento_id","tipo"),
	CONSTRAINT "nfe_xml_eventos_sha256_unique" UNIQUE("sha256"),
	CONSTRAINT "nfe_xml_eventos_tipo_check" CHECK ("nfe_xml_eventos"."tipo" IN ('cancelamento')),
	CONSTRAINT "nfe_xml_eventos_ambiente_check" CHECK ("nfe_xml_eventos"."ambiente" IN ('homologacao', 'producao')),
	CONSTRAINT "nfe_xml_eventos_origem_check" CHECK ("nfe_xml_eventos"."origem" IN ('notaas')),
	CONSTRAINT "nfe_xml_eventos_bytes_check" CHECK ("nfe_xml_eventos"."bytes" = octet_length("nfe_xml_eventos"."xml") AND "nfe_xml_eventos"."bytes" BETWEEN 1 AND 5000000),
	CONSTRAINT "nfe_xml_eventos_sha256_check" CHECK ("nfe_xml_eventos"."sha256" = encode(sha256("nfe_xml_eventos"."xml"), 'hex')),
	CONSTRAINT "nfe_xml_eventos_protocolo_check" CHECK ("nfe_xml_eventos"."protocolo" ~ '^[0-9]{1,30}$')
);
--> statement-breakpoint
ALTER TABLE "nfe_xml_eventos" ADD CONSTRAINT "nfe_xml_eventos_documento_id_nfe_documentos_id_fk" FOREIGN KEY ("documento_id") REFERENCES "public"."nfe_documentos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- ── Só inserção (mesma função da 0017) ──────────────────────────────────────
CREATE TRIGGER "nfe_xml_eventos_imutavel" BEFORE UPDATE OR DELETE ON "nfe_xml_eventos"
	FOR EACH ROW EXECUTE FUNCTION "nfe_xml_somente_insercao"();--> statement-breakpoint
CREATE TRIGGER "nfe_xml_eventos_sem_truncate" BEFORE TRUNCATE ON "nfe_xml_eventos"
	FOR EACH STATEMENT EXECUTE FUNCTION "nfe_xml_somente_insercao"();--> statement-breakpoint
-- ── O XML do cancelamento só entra para nota cancelada ──────────────────────
CREATE OR REPLACE FUNCTION "nfe_xml_eventos_confere_documento"() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
	doc "nfe_documentos"%ROWTYPE;
BEGIN
	SELECT * INTO doc FROM "nfe_documentos" WHERE "id" = NEW."documento_id" FOR SHARE;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'nfe_xml_eventos: documento % não existe', NEW."documento_id" USING ERRCODE = 'foreign_key_violation';
	END IF;
	IF NEW."tipo" = 'cancelamento' AND (doc."status" <> 'cancelled' OR doc."invoice_id" IS NULL OR doc."chave_acesso" IS NULL) THEN
		RAISE EXCEPTION 'nfe_xml_eventos: XML de cancelamento só é registrado para NF-e cancelada, com invoice_id e chave (documento %)', doc."id"
			USING ERRCODE = 'check_violation';
	END IF;
	IF NEW."ambiente" <> doc."ambiente" THEN
		RAISE EXCEPTION 'nfe_xml_eventos: ambiente % diferente do documento (%)', NEW."ambiente", doc."ambiente"
			USING ERRCODE = 'check_violation';
	END IF;
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "nfe_xml_eventos_confere_documento" BEFORE INSERT ON "nfe_xml_eventos"
	FOR EACH ROW EXECUTE FUNCTION "nfe_xml_eventos_confere_documento"();--> statement-breakpoint
-- ── Só o backend ────────────────────────────────────────────────────────────
ALTER TABLE "nfe_xml_eventos" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
		REVOKE ALL ON "nfe_xml_eventos" FROM anon;
	END IF;
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
		REVOKE ALL ON "nfe_xml_eventos" FROM authenticated;
	END IF;
END $$;
