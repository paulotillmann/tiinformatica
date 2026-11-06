-- Rollback da 0018_nfe_cancelamento. Rodar manualmente, com backup feito
-- antes, e remover a entrada 0018 de drizzle.__drizzle_migrations na mesma
-- transação.
--
-- ATENÇÃO: apaga o motivo, a data e o autor dos pedidos de cancelamento
-- gravados (a auditoria em audit_logs continua). cancelada_em é da 0011 e
-- fica.
BEGIN;
DROP TRIGGER IF EXISTS "nfe_documentos_cancelamento" ON "nfe_documentos";
DROP FUNCTION IF EXISTS "nfe_documentos_cancelamento"();
ALTER TABLE "nfe_documentos" DROP CONSTRAINT IF EXISTS "nfe_documentos_cancelamento_pedido_check";
ALTER TABLE "nfe_documentos" DROP CONSTRAINT IF EXISTS "nfe_documentos_cancelamento_motivo_check";
ALTER TABLE "nfe_documentos" DROP COLUMN IF EXISTS "cancelamento_solicitado_por";
ALTER TABLE "nfe_documentos" DROP COLUMN IF EXISTS "cancelamento_solicitado_em";
ALTER TABLE "nfe_documentos" DROP COLUMN IF EXISTS "cancelamento_motivo";
COMMIT;
