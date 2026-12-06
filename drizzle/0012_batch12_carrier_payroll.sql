CREATE TABLE "carrier_commission_details" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"month" varchar(16) NOT NULL,
	"store_id" uuid NOT NULL,
	"worker_no" varchar(64) DEFAULT '' NOT NULL,
	"staff_name" varchar(255) DEFAULT '' NOT NULL,
	"operator_name" varchar(255) DEFAULT '' NOT NULL,
	"standard_id" uuid,
	"standard_name" varchar(255) DEFAULT '' NOT NULL,
	"order_count" integer DEFAULT 0 NOT NULL,
	"commission_total" numeric(12, 2) DEFAULT '0' NOT NULL,
	"basis" varchar(16) DEFAULT 'estimate' NOT NULL,
	"ratio" numeric(8, 4) DEFAULT '1' NOT NULL,
	"payable" numeric(12, 2) DEFAULT '0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "carrier_commission_standards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"store_ids" jsonb,
	"operator_name" varchar(255) DEFAULT '' NOT NULL,
	"biz_type" varchar(255) DEFAULT '' NOT NULL,
	"mode" varchar(32) DEFAULT 'percent' NOT NULL,
	"rate_bp" integer DEFAULT 0 NOT NULL,
	"fixed_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"tiers" jsonb,
	"effective_from" varchar(16) DEFAULT '' NOT NULL,
	"effective_to" varchar(16),
	"note" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "carrier_payroll_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"payroll_id" uuid NOT NULL,
	"worker_no" varchar(64) DEFAULT '' NOT NULL,
	"staff_name" varchar(255) DEFAULT '' NOT NULL,
	"commission_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"reward_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"base_salary" numeric(12, 2) DEFAULT '0' NOT NULL,
	"allowance" numeric(12, 2) DEFAULT '0' NOT NULL,
	"deduction" numeric(12, 2) DEFAULT '0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "carrier_payrolls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"month" varchar(16) NOT NULL,
	"store_id" uuid NOT NULL,
	"status" varchar(32) DEFAULT 'draft' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "carrier_payrolls_dim_unique" UNIQUE("tenant_id","month","store_id")
);
--> statement-breakpoint
ALTER TABLE "carrier_commission_details" ADD CONSTRAINT "carrier_commission_details_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "carrier_commission_standards" ADD CONSTRAINT "carrier_commission_standards_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "carrier_payroll_lines" ADD CONSTRAINT "carrier_payroll_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "carrier_payroll_lines" ADD CONSTRAINT "carrier_payroll_lines_payroll_id_carrier_payrolls_id_fk" FOREIGN KEY ("payroll_id") REFERENCES "public"."carrier_payrolls"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "carrier_payrolls" ADD CONSTRAINT "carrier_payrolls_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;