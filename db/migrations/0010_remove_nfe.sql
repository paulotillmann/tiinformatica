DROP TABLE "integracao_requisicoes" CASCADE;--> statement-breakpoint
DROP TABLE "notas_fiscais" CASCADE;--> statement-breakpoint
DROP TABLE "webhook_eventos" CASCADE;--> statement-breakpoint
ALTER TABLE "clientes" DROP COLUMN "base_customer_id";--> statement-breakpoint
ALTER TABLE "clientes" DROP COLUMN "asaas_customer_id";--> statement-breakpoint
ALTER TABLE "produtos" DROP COLUMN "base_product_id";--> statement-breakpoint
ALTER TABLE "vendas" DROP COLUMN "base_sales_order_id";--> statement-breakpoint
DROP TYPE "public"."modelo_nfe";--> statement-breakpoint
DROP TYPE "public"."provider_integracao";--> statement-breakpoint
DROP TYPE "public"."status_nfe";