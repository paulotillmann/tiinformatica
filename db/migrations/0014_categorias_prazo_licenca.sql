-- Migration: 0014_categorias_prazo_licenca.sql
-- Adiciona campos de prazo de vencimento de licença à tabela categorias_produto

ALTER TABLE "categorias_produto" 
ADD COLUMN IF NOT EXISTS "prazo_licenca_valor" integer,
ADD COLUMN IF NOT EXISTS "prazo_licenca_unidade" varchar(10) CHECK ("prazo_licenca_unidade" IS NULL OR "prazo_licenca_unidade" IN ('DIAS', 'MESES'));

-- Atualiza SOFTWARE & LICENÇAS com 12 meses inicialmente
UPDATE "categorias_produto"
SET "prazo_licenca_valor" = 12, "prazo_licenca_unidade" = 'MESES'
WHERE UPPER("nome") = 'SOFTWARE & LICENÇAS' AND "prazo_licenca_valor" IS NULL;
