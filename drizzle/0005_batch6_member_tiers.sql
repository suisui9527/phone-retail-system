CREATE TABLE "member_balance_flows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"delta" numeric(12, 2) NOT NULL,
	"principal" numeric(12, 2) DEFAULT '0' NOT NULL,
	"gift" numeric(12, 2) DEFAULT '0' NOT NULL,
	"balance_after" numeric(12, 2) NOT NULL,
	"source" varchar(32) DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member_recharge_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"threshold_amount" numeric(12, 2) NOT NULL,
	"gift_amount" numeric(12, 2) NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member_tiers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(64) NOT NULL,
	"threshold" numeric(12, 2) DEFAULT '0' NOT NULL,
	"points_multiplier" numeric(5, 2) DEFAULT '1' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_tiers_tenant_name_unique" UNIQUE("tenant_id","name")
);
--> statement-breakpoint
CREATE TABLE "tenant_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"key" varchar(64) NOT NULL,
	"value" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_settings_tenant_key_unique" UNIQUE("tenant_id","key")
);
--> statement-breakpoint
ALTER TABLE "member_balance_flows" ADD CONSTRAINT "member_balance_flows_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_recharge_rules" ADD CONSTRAINT "member_recharge_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_tiers" ADD CONSTRAINT "member_tiers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD CONSTRAINT "tenant_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- 第六批数据：为已有商户播种默认 4 级（沿用现有命名）并把现有会员按累计消费一次性向上对齐等级（只升不降）
INSERT INTO "member_tiers" ("id", "tenant_id", "name", "threshold", "points_multiplier", "sort_order", "active", "created_at")
SELECT gen_random_uuid(), t."id", d."name", d."threshold", d."mult", d."ord", true, now()
FROM "tenants" t, (VALUES ('普通会员', 0, 1.00, 1), ('银卡会员', 2000, 1.20, 2), ('金卡会员', 10000, 1.50, 3), ('钻石会员', 30000, 2.00, 4)) AS d("name", "threshold", "mult", "ord");--> statement-breakpoint
-- 与上面播种的默认门槛同源：从高到低逐级对齐，每级只允许从更低等级升入（只升不降）
UPDATE "members" SET "tier" = '钻石会员' WHERE "tier" IN ('普通会员', '银卡会员', '金卡会员') AND "total_spent" >= 30000;--> statement-breakpoint
UPDATE "members" SET "tier" = '金卡会员' WHERE "tier" IN ('普通会员', '银卡会员') AND "total_spent" >= 10000;--> statement-breakpoint
UPDATE "members" SET "tier" = '银卡会员' WHERE "tier" = '普通会员' AND "total_spent" >= 2000;
