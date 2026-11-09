-- Integração NF-e — liberação CONTROLADA de produção (Etapa 9).
--
-- Troca as duas travas "só homologação" da 0011 (CHECKs *_trava_homologacao,
-- fora do schema Drizzle) por regras que valem para os dois ambientes:
--
--   nfe_documentos_ambiente_da_configuracao (BEFORE INSERT)
--     o documento nasce no ambiente da configuração fiscal ATIVA: documento de
--     produção só com a configuração em produção, e documento de homologação
--     não nasce com a configuração em produção. A linha da configuração fica
--     travada (FOR SHARE) até o fim da transação: a troca de ambiente espera;
--
--   fiscal_configuracoes_troca_ambiente (BEFORE UPDATE)
--     trocar o ambiente só sem documento em andamento (submitting, queued,
--     processing), e a troca zera configuracao_validada/validada_em: a
--     validação (1ª NF-e autorizada) vale para UM ambiente.
--
-- A liberação de fato continua nas travas de execução: NFE_PRODUCAO_AUTORIZADA
-- no Worker E nas Edge Functions, conferida por todo caminho que emite,
-- reenvia, concilia ou cancela. O ambiente do documento continua imutável
-- (trigger de histórico da 0012).
--
-- Nenhuma linha existente muda.
-- Rollback: db/rollbacks/0019_nfe_producao.down.sql — só enquanto não existir
-- configuração nem documento de produção; depois disso, a proteção é a trava.
ALTER TABLE "fiscal_configuracoes" DROP CONSTRAINT "fiscal_configuracoes_trava_homologacao";--> statement-breakpoint
ALTER TABLE "nfe_documentos" DROP CONSTRAINT "nfe_documentos_trava_homologacao";--> statement-breakpoint
CREATE OR REPLACE FUNCTION "nfe_documentos_ambiente_da_configuracao"() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
	ambiente_ativo text;
BEGIN
	SELECT "ambiente" INTO ambiente_ativo FROM "fiscal_configuracoes" WHERE "ativo" = true FOR SHARE;
	IF NEW."ambiente" = 'producao' AND ambiente_ativo IS DISTINCT FROM 'producao' THEN
		RAISE EXCEPTION 'nfe_documentos: documento de produção exige a configuração fiscal ativa em produção (ativa: %)', coalesce(ambiente_ativo, 'nenhuma')
			USING ERRCODE = 'check_violation';
	END IF;
	IF NEW."ambiente" = 'homologacao' AND ambiente_ativo = 'producao' THEN
		RAISE EXCEPTION 'nfe_documentos: documento de homologação com a configuração fiscal ativa em produção'
			USING ERRCODE = 'check_violation';
	END IF;
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "nfe_documentos_ambiente_da_configuracao" BEFORE INSERT ON "nfe_documentos"
	FOR EACH ROW EXECUTE FUNCTION "nfe_documentos_ambiente_da_configuracao"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "fiscal_configuracoes_troca_ambiente"() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
	IF NEW."ambiente" IS DISTINCT FROM OLD."ambiente" THEN
		IF EXISTS (SELECT 1 FROM "nfe_documentos" WHERE "status" IN ('submitting', 'queued', 'processing')) THEN
			RAISE EXCEPTION 'fiscal_configuracoes: ambiente não muda com NF-e em andamento (envio, fila ou processamento)'
				USING ERRCODE = 'check_violation';
		END IF;
		NEW."configuracao_validada" := false;
		NEW."validada_em" := NULL;
	END IF;
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "fiscal_configuracoes_troca_ambiente" BEFORE UPDATE ON "fiscal_configuracoes"
	FOR EACH ROW EXECUTE FUNCTION "fiscal_configuracoes_troca_ambiente"();
