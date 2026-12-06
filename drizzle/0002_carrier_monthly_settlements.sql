CREATE TABLE "carrier_rent_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"operator_name" varchar(255) DEFAULT '' NOT NULL,
	"store_id" uuid,
	"monthly_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"threshold_count" integer,
	"effective_from" varchar(16) DEFAULT '' NOT NULL,
	"effective_to" varchar(16),
	"note" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "carrier_settlement_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"settlement_id" uuid NOT NULL,
	"name" varchar(255) DEFAULT '' NOT NULL,
	"amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "carrier_settlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"operator_name" varchar(255) DEFAULT '' NOT NULL,
	"store_id" uuid NOT NULL,
	"month" varchar(16) NOT NULL,
	"order_count" integer DEFAULT 0 NOT NULL,
	"calc_commission" numeric(12, 2) DEFAULT '0' NOT NULL,
	"est_rate_pct" numeric(5, 2),
	"est_amount" numeric(12, 2),
	"actual_commission" numeric(12, 2),
	"rent_subsidy" numeric(12, 2) DEFAULT '0' NOT NULL,
	"rent_rule_id" uuid,
	"expected_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"received_amount" numeric(12, 2),
	"received_date" varchar(16),
	"status" varchar(32) DEFAULT 'pending' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "carrier_settlements_dim_unique" UNIQUE("tenant_id","operator_name","store_id","month")
);
--> statement-breakpoint
ALTER TABLE "carrier_configs" ADD COLUMN "est_deduction_rate" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "carrier_rent_rules" ADD CONSTRAINT "carrier_rent_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "carrier_settlement_lines" ADD CONSTRAINT "carrier_settlement_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "carrier_settlement_lines" ADD CONSTRAINT "carrier_settlement_lines_settlement_id_carrier_settlements_id_fk" FOREIGN KEY ("settlement_id") REFERENCES "public"."carrier_settlements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "carrier_settlements" ADD CONSTRAINT "carrier_settlements_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;