CREATE TABLE "serial_status_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"serial_id" uuid,
	"serial" varchar(255) NOT NULL,
	"from_label" varchar(32) DEFAULT '' NOT NULL,
	"to_label" varchar(32) DEFAULT '' NOT NULL,
	"source_type" varchar(32) DEFAULT '' NOT NULL,
	"source_id" uuid,
	"remark" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "serials" ADD COLUMN "biz_status" varchar(32) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "serial_status_events" ADD CONSTRAINT "serial_status_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;