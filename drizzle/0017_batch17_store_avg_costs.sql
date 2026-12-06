CREATE TABLE "store_avg_costs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"avg_cost" numeric(14, 4) DEFAULT '0' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_avg_costs_store_product_unique" UNIQUE("store_id","product_id")
);
--> statement-breakpoint
ALTER TABLE "store_avg_costs" ADD CONSTRAINT "store_avg_costs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_avg_costs" ADD CONSTRAINT "store_avg_costs_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_avg_costs" ADD CONSTRAINT "store_avg_costs_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- 存量播种（第十七批）：每个已有库存行生成门店均价，口径与旧结账回退链一致：
-- 同店最近入库批次成本 → 全商户最近入库批次成本 → 商品当前成本价。
-- 三步式（先商品价兜底，再全商户最近批次覆盖，最后同店最近批次覆盖），不用相关子查询。
INSERT INTO "store_avg_costs" ("tenant_id", "store_id", "product_id", "avg_cost")
SELECT s."tenant_id", s."store_id", s."product_id", pr."cost_price"
FROM "stock" s JOIN "products" pr ON pr."id" = s."product_id"
ON CONFLICT ("store_id", "product_id") DO NOTHING;--> statement-breakpoint
UPDATE "store_avg_costs" SET "avg_cost" = lb."cost_price"
FROM (SELECT DISTINCT ON (p."tenant_id", pi."product_id") p."tenant_id" AS t, pi."product_id" AS pid, pi."cost_price"
      FROM "purchase_items" pi JOIN "purchases" p ON p."id" = pi."purchase_id"
      ORDER BY p."tenant_id", pi."product_id", p."created_at" DESC) lb
WHERE lb.t = "store_avg_costs"."tenant_id" AND lb.pid = "store_avg_costs"."product_id";--> statement-breakpoint
UPDATE "store_avg_costs" SET "avg_cost" = lb."cost_price"
FROM (SELECT DISTINCT ON (p."tenant_id", p."store_id", pi."product_id") p."tenant_id" AS t, p."store_id" AS sid, pi."product_id" AS pid, pi."cost_price"
      FROM "purchase_items" pi JOIN "purchases" p ON p."id" = pi."purchase_id"
      ORDER BY p."tenant_id", p."store_id", pi."product_id", p."created_at" DESC) lb
WHERE lb.t = "store_avg_costs"."tenant_id" AND lb.sid = "store_avg_costs"."store_id" AND lb.pid = "store_avg_costs"."product_id";
