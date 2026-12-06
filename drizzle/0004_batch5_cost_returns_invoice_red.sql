CREATE TABLE "order_return_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"return_id" uuid NOT NULL,
	"order_item_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"qty" integer NOT NULL,
	"price" numeric(12, 2) NOT NULL,
	"line_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"refund_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"serials" text DEFAULT '' NOT NULL,
	"cost_total" numeric(12, 2),
	"assess_cost_total" numeric(12, 2)
);
--> statement-breakpoint
CREATE TABLE "order_returns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"return_no" varchar(32) NOT NULL,
	"order_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"member_id" uuid,
	"refund_total" numeric(12, 2) DEFAULT '0' NOT NULL,
	"cash_refund" numeric(12, 2) DEFAULT '0' NOT NULL,
	"points_used_back" integer DEFAULT 0 NOT NULL,
	"points_earned_back" integer DEFAULT 0 NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "red_of_id" uuid;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "red_invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "cost_total" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "assess_cost_total" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "order_return_items" ADD CONSTRAINT "order_return_items_return_id_order_returns_id_fk" FOREIGN KEY ("return_id") REFERENCES "public"."order_returns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_returns" ADD CONSTRAINT "order_returns_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_returns" ADD CONSTRAINT "order_returns_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;