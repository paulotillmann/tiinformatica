-- Rollback da 0019_nfe_producao. Rodar manualmente, com backup feito antes, e
-- remover a entrada 0019 de drizzle.__drizzle_migrations na mesma transação.
--
-- Volta as travas "só homologação" da 0011. SÓ FUNCIONA enquanto não existir
-- configuração fiscal nem documento de produção: os CHECKs falham sobre linhas
-- de produção (e nota de produção NUNCA é apagada). Depois da primeira NF-e de
-- produção, o rollback é pelas travas de execução (remover
-- NFE_PRODUCAO_AUTORIZADA do Worker e das Edge Functions), não por aqui.
--
-- Conferir antes (tem de dar 0 e 0):
--   select count(*) from fiscal_configuracoes where ambiente <> 'homologacao';
--   select count(*) from nfe_documentos where ambiente <> 'homologacao';
BEGIN;
DROP TRIGGER IF EXISTS "fiscal_configuracoes_troca_ambiente" ON "fiscal_configuracoes";
DROP TRIGGER IF EXISTS "nfe_documentos_ambiente_da_configuracao" ON "nfe_documentos";
DROP FUNCTION IF EXISTS "fiscal_configuracoes_troca_ambiente"();
DROP FUNCTION IF EXISTS "nfe_documentos_ambiente_da_configuracao"();
ALTER TABLE "fiscal_configuracoes" ADD CONSTRAINT "fiscal_configuracoes_trava_homologacao"
	CHECK ("ambiente" = 'homologacao');
ALTER TABLE "nfe_documentos" ADD CONSTRAINT "nfe_documentos_trava_homologacao"
	CHECK ("ambiente" = 'homologacao');
COMMIT;
