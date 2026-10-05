-- Integração NF-e — finalidade da compra na venda (fonte do indFinal).
--
-- Decisão do contador (05/10/2026): compra para uso próprio = consumidor final
-- (indFinal 1); compra para revenda = não consumidor final (indFinal 0).
-- A coluna nasce NULL e sem default de propósito: venda sem finalidade não
-- prepara NF-e (bloqueio CONSUMIDOR_FINAL_INDEFINIDO), nada é decidido no
-- silêncio.
--
-- `parcelas` já existe em produção (criada fora das migrations) e estava no
-- schema Drizzle sem migration: IF NOT EXISTS a alinha nos bancos novos e não
-- faz nada em produção.
--
-- O drift de contas_pagar.categoria fica de fora de propósito (o snapshot
-- mantém 'Fornecedor' para o próximo db:generate continuar acusando).
-- Rollback: db/rollbacks/0013_venda_finalidade_compra.down.sql.
CREATE TYPE "public"."finalidade_compra" AS ENUM('USO_PROPRIO', 'REVENDA');--> statement-breakpoint
ALTER TABLE "vendas" ADD COLUMN IF NOT EXISTS "parcelas" jsonb;--> statement-breakpoint
ALTER TABLE "vendas" ADD COLUMN "finalidade_compra" "finalidade_compra";
