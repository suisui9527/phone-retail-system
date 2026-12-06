CREATE TABLE "stocktake_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"stocktake_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"system_qty" integer DEFAULT 0 NOT NULL,
	"counted_qty" integer,
	"serials" text DEFAULT '' NOT NULL,
	"counted_serials" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stocktake_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"stocktake_no" varchar(64) NOT NULL,
	"store_id" uuid NOT NULL,
	"status" varchar(16) DEFAULT 'draft' NOT NULL,
	"created_by" uuid,
	"audited_by" uuid,
	"audited_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "ticket_status" varchar(16) DEFAULT '未收票' NOT NULL;--> statement-breakpoint
ALTER TABLE "fin_docs" ADD COLUMN "ticket_status" varchar(16) DEFAULT '未收票' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "assess_cost_price" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "purchase_items" ADD COLUMN "serials" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "purchases" ADD COLUMN "status" varchar(16) DEFAULT 'done' NOT NULL;--> statement-breakpoint
ALTER TABLE "purchases" ADD COLUMN "audited_by" uuid;--> statement-breakpoint
ALTER TABLE "purchases" ADD COLUMN "audited_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stocktake_items" ADD CONSTRAINT "stocktake_items_stocktake_id_stocktake_orders_id_fk" FOREIGN KEY ("stocktake_id") REFERENCES "public"."stocktake_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stocktake_items" ADD CONSTRAINT "stocktake_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stocktake_orders" ADD CONSTRAINT "stocktake_orders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stocktake_orders" ADD CONSTRAINT "stocktake_orders_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;