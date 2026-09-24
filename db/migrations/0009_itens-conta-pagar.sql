CREATE TABLE "itens_conta_pagar" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conta_pagar_id" uuid NOT NULL,
	"produto_id" uuid NOT NULL,
	"produto_descricao" text NOT NULL,
	"produto_unidade" text DEFAULT 'UND' NOT NULL,
	"quantidade" numeric(15, 3) NOT NULL,
	"valor_unitario" numeric(15, 2) NOT NULL,
	"valor_total_item" numeric(15, 2) DEFAULT '0' NOT NULL,
	"ordem" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contas_pagar" ADD COLUMN "numero_nf" varchar(20);--> statement-breakpoint
ALTER TABLE "contas_pagar" ADD COLUMN "serie_nf" varchar(5);--> statement-breakpoint
ALTER TABLE "contas_pagar" ADD COLUMN "tem_itens" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "contas_pagar" ADD COLUMN "subtotal_itens" numeric(15, 2) DEFAULT '0';--> statement-breakpoint
ALTER TABLE "contas_pagar" ADD COLUMN "valor_frete" numeric(15, 2) DEFAULT '0';--> statement-breakpoint
ALTER TABLE "contas_pagar" ADD COLUMN "valor_outras_despesas" numeric(15, 2) DEFAULT '0';--> statement-breakpoint
ALTER TABLE "itens_conta_pagar" ADD CONSTRAINT "itens_conta_pagar_conta_pagar_id_contas_pagar_id_fk" FOREIGN KEY ("conta_pagar_id") REFERENCES "public"."contas_pagar"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "itens_conta_pagar" ADD CONSTRAINT "itens_conta_pagar_produto_id_produtos_id_fk" FOREIGN KEY ("produto_id") REFERENCES "public"."produtos"("id") ON DELETE restrict ON UPDATE no action;