-- Resumo financeiro diário no WhatsApp (Contas a Pagar e Contas a Receber às 07:00 BRT).
--
-- Adiciona flags por usuário (`recebe_whatsapp_contas_pagar` e
-- `recebe_whatsapp_contas_receber`), tabela de log `financeiro_notificacoes`,
-- índices parciais de performance, função `public.fn_resumo_financeiro_diario_tick`
-- e job `resumo-financeiro-diario` no pg_cron às 10:00 UTC (07:00 America/Sao_Paulo).

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "recebe_whatsapp_contas_pagar" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "recebe_whatsapp_contas_receber" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "financeiro_notificacoes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tipo" text NOT NULL,
	"origem" text DEFAULT 'CRON' NOT NULL,
	"data_referencia" date NOT NULL,
	"qtd_vencendo_hoje" integer DEFAULT 0 NOT NULL,
	"qtd_em_atraso" integer DEFAULT 0 NOT NULL,
	"valor_total" numeric(15, 2) DEFAULT '0' NOT NULL,
	"usuario_id" text,
	"usuario_nome" text,
	"telefone" text,
	"status" text NOT NULL,
	"erro" text,
	"provider_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "financeiro_notificacoes" ADD CONSTRAINT "financeiro_notificacoes_usuario_id_users_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
ALTER TABLE "financeiro_notificacoes" DROP CONSTRAINT IF EXISTS "financeiro_notificacoes_tipo_check";
--> statement-breakpoint
ALTER TABLE "financeiro_notificacoes" ADD CONSTRAINT "financeiro_notificacoes_tipo_check"
  CHECK ("tipo" IN ('CONTAS_PAGAR', 'CONTAS_RECEBER'));
--> statement-breakpoint
ALTER TABLE "financeiro_notificacoes" DROP CONSTRAINT IF EXISTS "financeiro_notificacoes_origem_check";
--> statement-breakpoint
ALTER TABLE "financeiro_notificacoes" ADD CONSTRAINT "financeiro_notificacoes_origem_check"
  CHECK ("origem" IN ('CRON', 'MANUAL'));
--> statement-breakpoint
ALTER TABLE "financeiro_notificacoes" DROP CONSTRAINT IF EXISTS "financeiro_notificacoes_status_check";
--> statement-breakpoint
ALTER TABLE "financeiro_notificacoes" ADD CONSTRAINT "financeiro_notificacoes_status_check"
  CHECK ("status" IN ('ENVIADO', 'ERRO', 'SEM_TELEFONE'));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_financeiro_notificacoes_data_tipo"
  ON "financeiro_notificacoes" ("data_referencia" DESC, "tipo");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_financeiro_notificacoes_created_at"
  ON "financeiro_notificacoes" ("created_at" DESC);
--> statement-breakpoint
ALTER TABLE "financeiro_notificacoes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "service_role_all" ON "financeiro_notificacoes";
--> statement-breakpoint
CREATE POLICY "service_role_all" ON "financeiro_notificacoes"
  FOR ALL
  USING (current_setting('role') = 'service_role')
  WITH CHECK (current_setting('role') = 'service_role');
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_contas_pagar_vencimento_pendente"
  ON "contas_pagar" ("data_vencimento")
  WHERE "ativo" = true AND "status" IN ('ABERTO', 'LIQUIDADO_PARCIAL');
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_contas_receber_vencimento_pendente"
  ON "contas_receber" ("data_vencimento")
  WHERE "ativo" = true AND "status" IN ('ABERTO', 'LIQUIDADO_PARCIAL');
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS pg_cron;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.fn_resumo_financeiro_diario_tick(
  p_tipo text DEFAULT 'AMBOS',
  p_origem text DEFAULT 'CRON'
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, net, vault
AS $fn$
DECLARE
  v_url    text;
  v_secret text;
BEGIN
  SELECT decrypted_secret INTO v_url
    FROM vault.decrypted_secrets
   WHERE name = 'edge_resumo_financeiro_url';

  SELECT decrypted_secret INTO v_secret
    FROM vault.decrypted_secrets
   WHERE name = 'edge_resumo_financeiro_secret';

  -- Fallback automatico para o segredo do lembrete caso o segredo dedicado nao exista
  IF v_secret IS NULL THEN
    SELECT decrypted_secret INTO v_secret
      FROM vault.decrypted_secrets
     WHERE name = 'edge_lembrete_agenda_secret';
  END IF;

  IF v_url IS NULL OR v_secret IS NULL THEN
    RAISE WARNING 'fn_resumo_financeiro_diario_tick: segredos ausentes no Vault; resumo financeiro nao enviado';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url := v_url,
    headers := jsonb_build_object(
      'Content-Type',      'application/json',
      'x-webhook-secret',  v_secret
    ),
    body := jsonb_build_object(
      'tipo',         p_tipo,
      'origem',       p_origem,
      'disparado_em', now()
    ),
    timeout_milliseconds := 25000
  );
END;
$fn$;
--> statement-breakpoint
-- 10:00 UTC = 07:00 America/Sao_Paulo (todos os dias)
SELECT cron.schedule(
  'resumo-financeiro-diario',
  '0 10 * * *',
  $$ SELECT public.fn_resumo_financeiro_diario_tick('AMBOS', 'CRON'); $$
);

