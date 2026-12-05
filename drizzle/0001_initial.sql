-- 0001_initial: 手机零售销售系统初始建表（与 server/src/db/schema.ts 对应）
CREATE TABLE IF NOT EXISTS "tenants" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "name" varchar(255) NOT NULL,
  "contact" varchar(255),
  "phone" varchar(50),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "accounts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid,
  "username" varchar(255) NOT NULL,
  "password_hash" varchar(255) NOT NULL,
  "role" varchar(32) NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "accounts_username_unique" UNIQUE("username")
);
CREATE TABLE IF NOT EXISTS "sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "token" varchar(255) NOT NULL,
  "account_id" uuid NOT NULL,
  "role" varchar(32) NOT NULL,
  "tenant_id" uuid,
  "viewing_tenant_id" uuid,
  "expires_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "sessions_token_unique" UNIQUE("token"),
  CONSTRAINT "sessions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "accounts"("id")
);
CREATE TABLE IF NOT EXISTS "stores" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "name" varchar(255) NOT NULL,
  "address" varchar(500),
  "phone" varchar(50),
  "active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "stores_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
);
CREATE TABLE IF NOT EXISTS "staff" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "store_id" uuid,
  "name" varchar(255) NOT NULL,
  "role" varchar(32) NOT NULL,
  "phone" varchar(50),
  "active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "staff_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id"),
  CONSTRAINT "staff_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "stores"("id")
);
CREATE TABLE IF NOT EXISTS "products" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "name" varchar(255) NOT NULL,
  "spec" varchar(500),
  "barcode" varchar(255),
  "brand" varchar(255),
  "category" varchar(32) NOT NULL,
  "cost_price" numeric(12, 2) DEFAULT '0' NOT NULL,
  "retail_price" numeric(12, 2) DEFAULT '0' NOT NULL,
  "serial_managed" boolean DEFAULT false NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "products_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id"),
  CONSTRAINT "products_tenant_barcode_unique" UNIQUE("tenant_id", "barcode")
);
CREATE TABLE IF NOT EXISTS "stock" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "store_id" uuid NOT NULL,
  "product_id" uuid NOT NULL,
  "qty" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "stock_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id"),
  CONSTRAINT "stock_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "stores"("id"),
  CONSTRAINT "stock_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "products"("id"),
  CONSTRAINT "stock_store_product_unique" UNIQUE("store_id", "product_id")
);
CREATE TABLE IF NOT EXISTS "serials" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "store_id" uuid NOT NULL,
  "product_id" uuid NOT NULL,
  "serial" varchar(255) NOT NULL,
  "status" varchar(32) DEFAULT 'in_stock' NOT NULL,
  "order_id" uuid,
  "purchase_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "serials_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id"),
  CONSTRAINT "serials_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "stores"("id"),
  CONSTRAINT "serials_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "products"("id"),
  CONSTRAINT "serials_tenant_serial_unique" UNIQUE("tenant_id", "serial")
);
CREATE TABLE IF NOT EXISTS "purchases" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "store_id" uuid NOT NULL,
  "supplier" varchar(255),
  "remark" text,
  "total_cost" numeric(12, 2) DEFAULT '0' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_by" uuid,
  CONSTRAINT "purchases_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id"),
  CONSTRAINT "purchases_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "stores"("id")
);
CREATE TABLE IF NOT EXISTS "purchase_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "purchase_id" uuid NOT NULL,
  "product_id" uuid NOT NULL,
  "qty" integer NOT NULL,
  "cost_price" numeric(12, 2) NOT NULL,
  CONSTRAINT "purchase_items_purchase_id_purchases_id_fk" FOREIGN KEY ("purchase_id") REFERENCES "purchases"("id"),
  CONSTRAINT "purchase_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "products"("id")
);
CREATE TABLE IF NOT EXISTS "orders" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "store_id" uuid NOT NULL,
  "order_no" varchar(64) NOT NULL,
  "member_id" uuid,
  "subtotal" numeric(12, 2) DEFAULT '0' NOT NULL,
  "discount" numeric(12, 2) DEFAULT '0' NOT NULL,
  "points_used" integer DEFAULT 0 NOT NULL,
  "points_earned" integer DEFAULT 0 NOT NULL,
  "total" numeric(12, 2) DEFAULT '0' NOT NULL,
  "pay_method" varchar(64),
  "status" varchar(32) DEFAULT 'paid' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_by" uuid,
  CONSTRAINT "orders_order_no_unique" UNIQUE("order_no"),
  CONSTRAINT "orders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id"),
  CONSTRAINT "orders_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "stores"("id")
);
CREATE TABLE IF NOT EXISTS "order_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "order_id" uuid NOT NULL,
  "product_id" uuid NOT NULL,
  "qty" integer NOT NULL,
  "price" numeric(12, 2) NOT NULL,
  "serial" varchar(255),
  CONSTRAINT "order_items_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "orders"("id"),
  CONSTRAINT "order_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "products"("id")
);
CREATE TABLE IF NOT EXISTS "members" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "name" varchar(255) NOT NULL,
  "phone" varchar(50) NOT NULL,
  "tier" varchar(32) DEFAULT '普通会员' NOT NULL,
  "points" integer DEFAULT 0 NOT NULL,
  "balance" numeric(12, 2) DEFAULT '0' NOT NULL,
  "total_spent" numeric(12, 2) DEFAULT '0' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "members_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id"),
  CONSTRAINT "members_tenant_phone_unique" UNIQUE("tenant_id", "phone")
);
CREATE TABLE IF NOT EXISTS "stock_movements" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "store_id" uuid NOT NULL,
  "product_id" uuid NOT NULL,
  "type" varchar(32) NOT NULL,
  "qty_change" integer NOT NULL,
  "serial" varchar(255),
  "ref_id" uuid,
  "remark" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "stock_movements_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id"),
  CONSTRAINT "stock_movements_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "stores"("id"),
  CONSTRAINT "stock_movements_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "products"("id")
);
CREATE INDEX IF NOT EXISTS "idx_orders_tenant_created" ON "orders" ("tenant_id", "created_at");
CREATE INDEX IF NOT EXISTS "idx_stock_tenant_store" ON "stock" ("tenant_id", "store_id");
CREATE INDEX IF NOT EXISTS "idx_serials_tenant_status" ON "serials" ("tenant_id", "status");
CREATE INDEX IF NOT EXISTS "idx_movements_tenant_created" ON "stock_movements" ("tenant_id", "created_at");
