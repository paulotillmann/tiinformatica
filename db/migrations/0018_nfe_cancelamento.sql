-- Integração NF-e — cancelamento (Etapa 7).
--
--   cancelamento_motivo          xJust enviado à Notaas (15–255 caracteres);
--   cancelamento_solicitado_em   quando o pedido foi feito (Edge nfe-cancelar);
--   cancelamento_solicitado_por  users.id (Better-Auth) de quem pediu.
-- Os três vêm juntos: ou há pedido em aberto, ou não há nenhum. A Edge os
-- limpa se a Notaas recusar o pedido (nada foi pedido à SEFAZ).
--
-- Gatilho nfe_documentos_cancelamento (além do de histórico da 0012):
--   - o pedido só é gravado/alterado enquanto a nota está autorizada (issued);
--     depois de cancelada, nada dele muda;
--   - cancelada_em é preenchida SOZINHA na passagem issued → cancelled (consulta
--     de status ou webhook) e não muda mais; fora dessa passagem, é recusada;
--   - nota cancelada não sai de cancelled.
--
-- Só ADICIONA colunas anuláveis: nenhuma linha existente muda.
-- Rollback: db/rollbacks/0018_nfe_cancelamento.down.sql.
ALTER TABLE "nfe_documentos" ADD COLUMN "cancelamento_motivo" text;--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD COLUMN "cancelamento_solicitado_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD COLUMN "cancelamento_solicitado_por" text;--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD CONSTRAINT "nfe_documentos_cancelamento_motivo_check" CHECK ("nfe_documentos"."cancelamento_motivo" IS NULL OR char_length("nfe_documentos"."cancelamento_motivo") BETWEEN 15 AND 255);--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD CONSTRAINT "nfe_documentos_cancelamento_pedido_check" CHECK (("nfe_documentos"."cancelamento_motivo" IS NULL) = ("nfe_documentos"."cancelamento_solicitado_em" IS NULL) AND ("nfe_documentos"."cancelamento_motivo" IS NULL) = ("nfe_documentos"."cancelamento_solicitado_por" IS NULL));--> statement-breakpoint
CREATE OR REPLACE FUNCTION "nfe_documentos_cancelamento"() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
	IF OLD."status" = 'cancelled' AND NEW."status" <> 'cancelled' THEN
		RAISE EXCEPTION 'nfe_documentos: nota cancelada não muda de status (pedido: %)', NEW."status"
			USING ERRCODE = 'check_violation';
	END IF;

	IF NEW."cancelamento_motivo" IS DISTINCT FROM OLD."cancelamento_motivo"
		OR NEW."cancelamento_solicitado_em" IS DISTINCT FROM OLD."cancelamento_solicitado_em"
		OR NEW."cancelamento_solicitado_por" IS DISTINCT FROM OLD."cancelamento_solicitado_por" THEN
		IF OLD."status" <> 'issued' OR NEW."status" <> 'issued' THEN
			RAISE EXCEPTION 'nfe_documentos: pedido de cancelamento só muda com a nota autorizada (status %)', OLD."status"
				USING ERRCODE = 'check_violation';
		END IF;
	END IF;

	IF OLD."status" = 'issued' AND NEW."status" = 'cancelled' THEN
		IF NEW."cancelada_em" IS NULL THEN
			NEW."cancelada_em" := now();
		END IF;
	ELSIF NEW."cancelada_em" IS DISTINCT FROM OLD."cancelada_em" THEN
		RAISE EXCEPTION 'nfe_documentos: cancelada_em só é gravada na passagem para cancelled'
			USING ERRCODE = 'check_violation';
	END IF;

	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "nfe_documentos_cancelamento" BEFORE UPDATE ON "nfe_documentos"
	FOR EACH ROW EXECUTE FUNCTION "nfe_documentos_cancelamento"();
