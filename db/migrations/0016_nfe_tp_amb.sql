-- Integração NF-e — ambiente informado pela Notaas (tpAmb) por documento.
--
-- 1 = produção, 2 = homologação, NULL = ainda não informado. O 202 da emissão
-- e o webhook da Notaas costumam vir sem tpAmb; só a consulta de status traz.
-- Antes desta coluna o tpAmb da consulta não era guardado, e o alerta de
-- produção disparava com tpAmb nulo (falso positivo). Gravado uma vez pela
-- regra única de _shared/nfe-estado.ts; valor posterior diferente vira
-- divergência auditada, não sobrescreve.
--
-- Só ADICIONA: coluna nullable e CHECK que aceita NULL. Nenhuma linha muda;
-- as 5 NF-e já autorizadas ganham o valor na próxima consulta de status.
-- O trigger nfe_documentos_protege_historico não cobre esta coluna.
--
-- Numerada 0016 porque 0014/0015 existem em arquivo mas ficaram fora do
-- _journal.json (aplicadas fora do db:migrate); este arquivo NÃO as inclui.
-- Rollback: db/rollbacks/0016_nfe_tp_amb.down.sql.
ALTER TABLE "nfe_documentos" ADD COLUMN "tp_amb" integer;--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD CONSTRAINT "nfe_documentos_tp_amb_check" CHECK ("nfe_documentos"."tp_amb" IS NULL OR "nfe_documentos"."tp_amb" IN (1, 2));
