CREATE TABLE "carrier_prepaid_flows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"operator_name" varchar(255) DEFAULT '' NOT NULL,
	"store_id" uuid NOT NULL,
	"kind" varchar(16) NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "carrier_recon_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"month" varchar(16) NOT NULL,
	"operator_name" varchar(255) DEFAULT '' NOT NULL,
	"file_name" varchar(255) DEFAULT '' NOT NULL,
	"total_rows" integer DEFAULT 0 NOT NULL,
	"matched_rows" integer DEFAULT 0 NOT NULL,
	"unmatched_rows" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "carrier_recon_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"import_id" uuid NOT NULL,
	"raw_order_no" varchar(128) DEFAULT '' NOT NULL,
	"actual_commission" numeric(12, 2) DEFAULT '0' NOT NULL,
	"matched_order_id" uuid,
	"status" varchar(32) DEFAULT 'no_order' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "carrier_orders" ADD COLUMN "actual_commission" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "carrier_targets" ADD COLUMN "metric" varchar(32) DEFAULT 'count' NOT NULL;--> statement-breakpoint
ALTER TABLE "carrier_prepaid_flows" ADD CONSTRAINT "carrier_prepaid_flows_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "carrier_recon_imports" ADD CONSTRAINT "carrier_recon_imports_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "carrier_recon_lines" ADD CONSTRAINT "carrier_recon_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "carrier_recon_lines" ADD CONSTRAINT "carrier_recon_lines_import_id_carrier_recon_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."carrier_recon_imports"("id") ON DELETE no action ON UPDATE no action;