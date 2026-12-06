CREATE TABLE "serial_type_conversions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"conv_no" varchar(32) NOT NULL,
	"store_id" uuid NOT NULL,
	"from_type" varchar(32) DEFAULT '' NOT NULL,
	"to_type" varchar(32) NOT NULL,
	"serials" text DEFAULT '[]' NOT NULL,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"note" text,
	"created_by" uuid,
	"audited_by" uuid,
	"audited_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "serials" ADD COLUMN "unit_type" varchar(32) DEFAULT 'sale' NOT NULL;--> statement-breakpoint
ALTER TABLE "serial_type_conversions" ADD CONSTRAINT "serial_type_conversions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;