-- Integração NF-e (modelo 55) via Notaas — Parte 1: fundação.
--
-- Migration puramente aditiva: cria três tabelas novas, habilita RLS nelas,
-- trava o ambiente em homologação e cadastra a tela /ADMIN/FISCAL (uma linha
-- em telas_sistema). Nenhuma tabela ou coluna existente é alterada.
-- Rollback: db/rollbacks/0011_fiscal_nfe_notaas.down.sql.
--
-- Observação: o drizzle-kit também emitiu `ALTER TABLE contas_pagar ALTER
-- COLUMN categoria SET DEFAULT 'Fornecedor / Peças'` (drift do commit 383fc59,
-- sem relação com o fiscal). A linha foi retirada daqui e o 0011_snapshot.json
-- mantém o default antigo ('Fornecedor'), para o próximo `db:generate` ainda
-- acusar o drift e ele ser tratado numa migration própria.

CREATE TABLE "fiscal_configuracoes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid,
	"ativo" boolean DEFAULT true NOT NULL,
	"ambiente" text DEFAULT 'homologacao' NOT NULL,
	"cnpj" text NOT NULL,
	"razao_social" text NOT NULL,
	"nome_fantasia" text,
	"inscricao_estadual" text NOT NULL,
	"inscricao_municipal" text,
	"crt" integer NOT NULL,
	"serie_nfe" integer DEFAULT 1 NOT NULL,
	"natureza_operacao_padrao" text NOT NULL,
	"cep" text NOT NULL,
	"logradouro" text NOT NULL,
	"numero" text NOT NULL,
	"complemento" text,
	"bairro" text NOT NULL,
	"cidade" text NOT NULL,
	"codigo_municipio_ibge" text NOT NULL,
	"uf" char(2) NOT NULL,
	"email_fiscal" text,
	"telefone" text,
	"certificado_status" text,
	"certificado_validade" timestamp with time zone,
	"configuracao_validada" boolean DEFAULT false NOT NULL,
	"validada_em" timestamp with time zone,
	"ultimo_teste_em" timestamp with time zone,
	"ultimo_teste_resultado" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiscal_configuracoes_ambiente_check" CHECK ("fiscal_configuracoes"."ambiente" IN ('homologacao', 'producao')),
	CONSTRAINT "fiscal_configuracoes_cnpj_check" CHECK ("fiscal_configuracoes"."cnpj" ~ '^[0-9]{14}$'),
	CONSTRAINT "fiscal_configuracoes_crt_check" CHECK ("fiscal_configuracoes"."crt" BETWEEN 1 AND 4),
	CONSTRAINT "fiscal_configuracoes_serie_check" CHECK ("fiscal_configuracoes"."serie_nfe" BETWEEN 0 AND 999),
	CONSTRAINT "fiscal_configuracoes_ibge_check" CHECK ("fiscal_configuracoes"."codigo_municipio_ibge" ~ '^[0-9]{7}$'),
	CONSTRAINT "fiscal_configuracoes_cep_check" CHECK ("fiscal_configuracoes"."cep" ~ '^[0-9]{8}$')
);
--> statement-breakpoint
CREATE TABLE "nfe_documentos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"empresa_id" uuid,
	"origem_id" uuid,
	"invoice_id" text,
	"modelo" integer DEFAULT 55 NOT NULL,
	"ambiente" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"numero" integer,
	"serie" integer,
	"chave_acesso" text,
	"protocolo" text,
	"codigo_status" integer,
	"motivo" text,
	"valor_produtos" numeric(14, 2),
	"valor_total" numeric(14, 2),
	"valor_tributos" numeric(14, 2),
	"destinatario_documento" text,
	"destinatario_nome" text,
	"destinatario_uf" char(2),
	"payload_envio" jsonb,
	"retorno_api" jsonb,
	"erro_detalhes" jsonb,
	"emitida_em" timestamp with time zone,
	"cancelada_em" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "nfe_documentos_invoice_id_unique" UNIQUE("invoice_id"),
	CONSTRAINT "nfe_documentos_ambiente_check" CHECK ("nfe_documentos"."ambiente" IN ('homologacao', 'producao')),
	CONSTRAINT "nfe_documentos_status_check" CHECK ("nfe_documentos"."status" IN ('queued', 'processing', 'issued', 'error', 'cancelled', 'inutilized'))
);
--> statement-breakpoint
CREATE TABLE "nfe_eventos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"nfe_documento_id" uuid,
	"invoice_id" text,
	"evento" text NOT NULL,
	"delivery_id" text,
	"payload" jsonb NOT NULL,
	"assinatura_verificada" boolean DEFAULT false NOT NULL,
	"processado_em" timestamp with time zone,
	"recebido_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "nfe_eventos_delivery_id_unique" UNIQUE("delivery_id")
);
--> statement-breakpoint
ALTER TABLE "nfe_eventos" ADD CONSTRAINT "nfe_eventos_nfe_documento_id_nfe_documentos_id_fk" FOREIGN KEY ("nfe_documento_id") REFERENCES "public"."nfe_documentos"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fiscal_configuracoes_unica_ativa_idx" ON "fiscal_configuracoes" USING btree ("ativo") WHERE "fiscal_configuracoes"."ativo" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "nfe_documentos_chave_acesso_idx" ON "nfe_documentos" USING btree ("chave_acesso") WHERE "nfe_documentos"."chave_acesso" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "nfe_documentos_origem_idx" ON "nfe_documentos" USING btree ("origem_id");--> statement-breakpoint
CREATE INDEX "nfe_documentos_status_idx" ON "nfe_documentos" USING btree ("status");--> statement-breakpoint
CREATE INDEX "nfe_documentos_created_at_idx" ON "nfe_documentos" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "nfe_eventos_invoice_id_idx" ON "nfe_eventos" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "nfe_eventos_documento_idx" ON "nfe_eventos" USING btree ("nfe_documento_id");--> statement-breakpoint

-- ─── A partir daqui é SQL escrito à mão ─────────────────────────────────────

-- RLS sem nenhuma policy = acesso negado para anon e authenticated. O app lê
-- e grava pelo Drizzle (role postgres) e as Edge Functions usam service_role;
-- os dois ignoram RLS. O REVOKE é a segunda trava: mesmo que alguém crie uma
-- policy permissiva no futuro, a chave pública continua sem privilégio aqui.
ALTER TABLE "fiscal_configuracoes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "nfe_documentos" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "nfe_eventos" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
		REVOKE ALL ON "fiscal_configuracoes", "nfe_documentos", "nfe_eventos" FROM anon;
	END IF;
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
		REVOKE ALL ON "fiscal_configuracoes", "nfe_documentos", "nfe_eventos" FROM authenticated;
	END IF;
END $$;--> statement-breakpoint

-- Trava de produção. Os CHECKs de `ambiente` acima já preveem 'producao' (é o
-- modelo final); estes dois, separados de propósito, impedem que qualquer
-- caminho — tela, action, Edge Function ou SQL manual — grave produção antes da
-- autorização explícita. Liberar = uma migration própria com DROP CONSTRAINT.
-- Ficam fora do schema Drizzle: o drizzle-kit não os enxerga, então nenhum
-- `db:generate` futuro vai propor removê-los por engano.
ALTER TABLE "fiscal_configuracoes" ADD CONSTRAINT "fiscal_configuracoes_trava_homologacao"
	CHECK ("ambiente" = 'homologacao');--> statement-breakpoint
ALTER TABLE "nfe_documentos" ADD CONSTRAINT "nfe_documentos_trava_homologacao"
	CHECK ("ambiente" = 'homologacao');--> statement-breakpoint

-- Tela de permissão, para a matriz de Perfis de Acesso liberar a área fiscal a
-- perfis que não são administradores. Em banco sem o módulo ADMINISTRACAO o
-- SELECT não devolve linha e nada é inserido.
INSERT INTO "telas_sistema" ("modulo_id", "nome", "slug", "rota", "ordem")
SELECT "id", 'CONFIGURAÇÕES FISCAIS', 'CONFIGURACOES-FISCAIS', '/ADMIN/FISCAL', 4
  FROM "modulos_sistema"
 WHERE "slug" = 'ADMINISTRACAO'
ON CONFLICT DO NOTHING;