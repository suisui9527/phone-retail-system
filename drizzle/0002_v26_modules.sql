-- 0002_v26_modules: artifact v26 全模块同步新增表 + Phase-1 四张表补列
-- 由 drizzle-kit generate 全量结果改写：删掉 0001 已建表的 CREATE/FK，只保留新表与补列。
CREATE TABLE "as_discount_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(60) DEFAULT '' NOT NULL,
	"category" varchar(40) DEFAULT '' NOT NULL,
	"days_limit" integer DEFAULT 0 NOT NULL,
	"rate_bp" integer DEFAULT 0 NOT NULL,
	"note" varchar(200) DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "as_factory_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"as_order_id" uuid,
	"as_order_no" varchar(64) DEFAULT '' NOT NULL,
	"factory_name" varchar(60) DEFAULT '' NOT NULL,
	"factory_no" varchar(60) DEFAULT '' NOT NULL,
	"channel" varchar(40) DEFAULT '' NOT NULL,
	"warranty" varchar(10) DEFAULT '' NOT NULL,
	"sent_date" varchar(10) DEFAULT '' NOT NULL,
	"express_no" varchar(60) DEFAULT '' NOT NULL,
	"reason" varchar(300) DEFAULT '' NOT NULL,
	"status" varchar(32) DEFAULT 'sent' NOT NULL,
	"return_date" varchar(10) DEFAULT '' NOT NULL,
	"part_name" varchar(60) DEFAULT '' NOT NULL,
	"part_spec" varchar(60) DEFAULT '' NOT NULL,
	"barcode" varchar(60) DEFAULT '' NOT NULL,
	"product_id" uuid,
	"part_cost" numeric(12, 2) DEFAULT '0' NOT NULL,
	"part_fee" numeric(12, 2) DEFAULT '0' NOT NULL,
	"qty" integer DEFAULT 1 NOT NULL,
	"receiver_name" varchar(40) DEFAULT '' NOT NULL,
	"repairer_name" varchar(40) DEFAULT '' NOT NULL,
	"buyout_status" varchar(32) DEFAULT 'pending' NOT NULL,
	"buyout_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"buyout_at" timestamp with time zone,
	"buyout_posted" boolean DEFAULT false NOT NULL,
	"note" varchar(200) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "as_old_part_sales" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"part_id" uuid NOT NULL,
	"part_name" varchar(60) DEFAULT '' NOT NULL,
	"store_id" uuid,
	"qty" integer DEFAULT 1 NOT NULL,
	"price" numeric(12, 2) DEFAULT '0' NOT NULL,
	"buyer" varchar(40) DEFAULT '' NOT NULL,
	"channel" varchar(40) DEFAULT '' NOT NULL,
	"operator_name" varchar(64) DEFAULT '' NOT NULL,
	"account_id" uuid,
	"sale_date" varchar(10) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "as_old_parts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"as_order_id" uuid,
	"as_order_no" varchar(64) DEFAULT '' NOT NULL,
	"name" varchar(60) NOT NULL,
	"spec" varchar(60) DEFAULT '' NOT NULL,
	"product_id" uuid,
	"serial" varchar(60) DEFAULT '' NOT NULL,
	"cost" numeric(12, 2) DEFAULT '0' NOT NULL,
	"warranty" varchar(10) DEFAULT '' NOT NULL,
	"collector" varchar(40) DEFAULT '' NOT NULL,
	"qty" integer DEFAULT 1 NOT NULL,
	"status" varchar(32) DEFAULT 'in_stock' NOT NULL,
	"note" varchar(200) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "as_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"order_no" varchar(64) NOT NULL,
	"kind" varchar(32) DEFAULT 'repair' NOT NULL,
	"customer_name" varchar(40) DEFAULT '' NOT NULL,
	"customer_phone" varchar(30) DEFAULT '' NOT NULL,
	"member_id" uuid,
	"sales_order_id" uuid,
	"sales_order_no" varchar(64) DEFAULT '' NOT NULL,
	"product_id" uuid,
	"product_name" varchar(80) DEFAULT '' NOT NULL,
	"imei" varchar(40) DEFAULT '' NOT NULL,
	"fault_type" varchar(40) DEFAULT '' NOT NULL,
	"fault_desc" varchar(300) DEFAULT '' NOT NULL,
	"inspection_result" varchar(300) DEFAULT '' NOT NULL,
	"quote" numeric(12, 2) DEFAULT '0' NOT NULL,
	"fee" numeric(12, 2) DEFAULT '0' NOT NULL,
	"parts_cost" numeric(12, 2) DEFAULT '0' NOT NULL,
	"account_id" uuid,
	"fee_posted" boolean DEFAULT false NOT NULL,
	"parts_posted" boolean DEFAULT false NOT NULL,
	"refund" numeric(12, 2) DEFAULT '0' NOT NULL,
	"rule_id" uuid,
	"rule_name" varchar(60) DEFAULT '' NOT NULL,
	"exchange_product_id" uuid,
	"exchange_product_name" varchar(80) DEFAULT '' NOT NULL,
	"exchange_imei" varchar(40) DEFAULT '' NOT NULL,
	"exchange_diff" numeric(12, 2) DEFAULT '0' NOT NULL,
	"reversed" boolean DEFAULT false NOT NULL,
	"buyout" boolean DEFAULT false NOT NULL,
	"buyout_factory" varchar(60) DEFAULT '' NOT NULL,
	"buyout_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"warranty" varchar(10) DEFAULT '' NOT NULL,
	"transfer_pending" boolean DEFAULT false NOT NULL,
	"location_label" varchar(80) DEFAULT '' NOT NULL,
	"converted_to" varchar(32) DEFAULT '' NOT NULL,
	"converted_id" uuid,
	"status" varchar(32) DEFAULT 'pending_check' NOT NULL,
	"note" varchar(200) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "as_price_payouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"rule_id" uuid NOT NULL,
	"rule_name" varchar(60) DEFAULT '' NOT NULL,
	"store_id" uuid NOT NULL,
	"sales_order_id" uuid NOT NULL,
	"sales_order_no" varchar(64) DEFAULT '' NOT NULL,
	"order_item_id" uuid NOT NULL,
	"customer_name" varchar(40) DEFAULT '' NOT NULL,
	"customer_phone" varchar(30) DEFAULT '' NOT NULL,
	"product_id" uuid NOT NULL,
	"product_name" varchar(80) DEFAULT '' NOT NULL,
	"buy_price" numeric(12, 2) DEFAULT '0' NOT NULL,
	"current_price" numeric(12, 2) DEFAULT '0' NOT NULL,
	"payout" numeric(12, 2) DEFAULT '0' NOT NULL,
	"account_id" uuid,
	"status" varchar(32) DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "as_price_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(60) DEFAULT '' NOT NULL,
	"days" integer DEFAULT 0 NOT NULL,
	"category" varchar(40) DEFAULT '' NOT NULL,
	"note" varchar(200) DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "as_quotes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid,
	"model" varchar(60) DEFAULT '' NOT NULL,
	"fault_type" varchar(40) DEFAULT '' NOT NULL,
	"product_id" uuid,
	"part_name" varchar(60) DEFAULT '' NOT NULL,
	"spec" varchar(60) DEFAULT '' NOT NULL,
	"category" varchar(40) DEFAULT '' NOT NULL,
	"quote" numeric(12, 2) DEFAULT '0' NOT NULL,
	"parts" numeric(12, 2) DEFAULT '0' NOT NULL,
	"labor" numeric(12, 2) DEFAULT '0' NOT NULL,
	"image_key" varchar(255) DEFAULT '' NOT NULL,
	"image_url" varchar(500) DEFAULT '' NOT NULL,
	"note" varchar(200) DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "as_transfers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"as_order_id" uuid NOT NULL,
	"as_order_no" varchar(64) DEFAULT '' NOT NULL,
	"from_store_id" uuid,
	"to_store_id" uuid,
	"to_label" varchar(80) DEFAULT '' NOT NULL,
	"status" varchar(32) DEFAULT 'received' NOT NULL,
	"warranty" varchar(10) DEFAULT '' NOT NULL,
	"product_name" varchar(80) DEFAULT '' NOT NULL,
	"product_spec" varchar(60) DEFAULT '' NOT NULL,
	"product_type" varchar(40) DEFAULT '' NOT NULL,
	"serial" varchar(40) DEFAULT '' NOT NULL,
	"submitted_by" varchar(64) DEFAULT '' NOT NULL,
	"received_at" timestamp with time zone,
	"note" varchar(200) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "asset_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"asset_name" varchar(60) DEFAULT '' NOT NULL,
	"type" varchar(16) DEFAULT 'status' NOT NULL,
	"from_store_id" uuid,
	"to_store_id" uuid,
	"detail" text DEFAULT '' NOT NULL,
	"amount_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "asset_depreciations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"asset_name" varchar(60) DEFAULT '' NOT NULL,
	"store_id" uuid,
	"period" varchar(7) DEFAULT '' NOT NULL,
	"amount_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "asset_products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" varchar(16) DEFAULT 'fixed' NOT NULL,
	"name" varchar(60) NOT NULL,
	"category" varchar(30) DEFAULT '' NOT NULL,
	"spec" varchar(60) DEFAULT '' NOT NULL,
	"unit" varchar(10) DEFAULT '台' NOT NULL,
	"ref_price_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "asset_sales" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"asset_name" varchar(60) DEFAULT '' NOT NULL,
	"store_id" uuid,
	"sale_date" varchar(10) DEFAULT '' NOT NULL,
	"price_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"book_value_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"buyer" varchar(60) DEFAULT '' NOT NULL,
	"account_id" uuid,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "carrier_channels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"operator_name" varchar(255) DEFAULT '' NOT NULL,
	"name" varchar(255) NOT NULL,
	"contact" varchar(255) DEFAULT '' NOT NULL,
	"phone" varchar(50) DEFAULT '' NOT NULL,
	"settle_method" varchar(255) DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "carrier_commission_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"category_id" uuid,
	"category_name" varchar(255) DEFAULT '' NOT NULL,
	"scheme_id" uuid,
	"operator_name" varchar(255) DEFAULT '' NOT NULL,
	"biz_type" varchar(255) DEFAULT '' NOT NULL,
	"plan_name" varchar(255) DEFAULT '' NOT NULL,
	"mode" varchar(32) DEFAULT 'percent' NOT NULL,
	"rate_bp" integer DEFAULT 0 NOT NULL,
	"fixed_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "carrier_configs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" varchar(32) NOT NULL,
	"name" varchar(255) NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "carrier_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"order_no" varchar(64) NOT NULL,
	"operator_name" varchar(255) DEFAULT '' NOT NULL,
	"biz_type" varchar(255) DEFAULT '' NOT NULL,
	"plan_name" varchar(255) DEFAULT '' NOT NULL,
	"plan_id" uuid,
	"member_id" uuid,
	"customer_name" varchar(255) DEFAULT '' NOT NULL,
	"customer_phone" varchar(50) DEFAULT '' NOT NULL,
	"id_card" varchar(50) DEFAULT '' NOT NULL,
	"worker_no" varchar(64) DEFAULT '' NOT NULL,
	"amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"commission" numeric(12, 2) DEFAULT '0' NOT NULL,
	"commission_rule_id" uuid,
	"commission_paid" boolean DEFAULT false NOT NULL,
	"scheme_id" uuid,
	"linked_order_id" uuid,
	"account_id" uuid,
	"status" varchar(32) DEFAULT 'active' NOT NULL,
	"refund_note" text DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "carrier_plan_users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"operator_name" varchar(255) DEFAULT '' NOT NULL,
	"plan_name" varchar(255) DEFAULT '' NOT NULL,
	"customer_name" varchar(255) DEFAULT '' NOT NULL,
	"phone" varchar(50) DEFAULT '' NOT NULL,
	"id_card" varchar(50) DEFAULT '' NOT NULL,
	"store_id" uuid,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "carrier_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"operator_name" varchar(255) DEFAULT '' NOT NULL,
	"biz_type" varchar(255) DEFAULT '' NOT NULL,
	"name" varchar(255) NOT NULL,
	"price" numeric(12, 2) DEFAULT '0' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "carrier_rewards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"target_id" uuid NOT NULL,
	"month" varchar(16) NOT NULL,
	"store_id" uuid,
	"worker_no" varchar(64) DEFAULT '' NOT NULL,
	"achieved_count" integer DEFAULT 0 NOT NULL,
	"achieved_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"reward" numeric(12, 2) DEFAULT '0' NOT NULL,
	"status" varchar(32) DEFAULT 'pending' NOT NULL,
	"account_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "carrier_rule_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "carrier_schemes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"scope" varchar(32) DEFAULT 'all' NOT NULL,
	"store_id" uuid,
	"worker_no" varchar(64) DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "carrier_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"month" varchar(16) NOT NULL,
	"store_id" uuid,
	"worker_no" varchar(64) DEFAULT '' NOT NULL,
	"target_count" integer DEFAULT 0 NOT NULL,
	"target_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"reward" numeric(12, 2) DEFAULT '0' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "carrier_worker_nos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid,
	"worker_no" varchar(64) NOT NULL,
	"staff_name" varchar(255) DEFAULT '' NOT NULL,
	"operator_name" varchar(255) DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dist_exchanges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"distributor_id" uuid NOT NULL,
	"out_product_id" uuid,
	"out_name" varchar(255) DEFAULT '' NOT NULL,
	"out_imei" varchar(64) DEFAULT '' NOT NULL,
	"in_product_id" uuid,
	"in_name" varchar(255) DEFAULT '' NOT NULL,
	"in_imei" varchar(64) DEFAULT '' NOT NULL,
	"diff_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dist_order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"spec" varchar(500) DEFAULT '' NOT NULL,
	"price" numeric(12, 2) NOT NULL,
	"qty" integer NOT NULL,
	"imeis" text DEFAULT '[]' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dist_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"order_no" varchar(64) NOT NULL,
	"distributor_id" uuid NOT NULL,
	"distributor_name" varchar(255) DEFAULT '' NOT NULL,
	"total_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"paid_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"returned_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"settle_mode" varchar(16) DEFAULT 'cash' NOT NULL,
	"due_date" varchar(10) DEFAULT '' NOT NULL,
	"bill_id" uuid,
	"status" varchar(32) DEFAULT 'active' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dist_price_protections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"distributor_id" uuid NOT NULL,
	"distributor_name" varchar(255) DEFAULT '' NOT NULL,
	"product_id" uuid,
	"product_name" varchar(255) DEFAULT '' NOT NULL,
	"qty" integer DEFAULT 0 NOT NULL,
	"old_price" numeric(12, 2) DEFAULT '0' NOT NULL,
	"new_price" numeric(12, 2) DEFAULT '0' NOT NULL,
	"diff_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"status" varchar(32) DEFAULT 'pending' NOT NULL,
	"account_id" uuid,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dist_rebate_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"distributor_id" uuid,
	"basis" varchar(16) DEFAULT 'amount' NOT NULL,
	"mode" varchar(16) DEFAULT 'percent' NOT NULL,
	"rate_bp" integer DEFAULT 0 NOT NULL,
	"fixed_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"threshold_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"threshold_qty" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dist_rebates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"distributor_id" uuid NOT NULL,
	"distributor_name" varchar(255) DEFAULT '' NOT NULL,
	"rule_id" uuid,
	"rule_name" varchar(255) DEFAULT '' NOT NULL,
	"period_from" varchar(10) DEFAULT '' NOT NULL,
	"period_to" varchar(10) DEFAULT '' NOT NULL,
	"sales_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"qty" integer DEFAULT 0 NOT NULL,
	"rebate_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"status" varchar(32) DEFAULT 'pending' NOT NULL,
	"account_id" uuid,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dist_returns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"distributor_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"product_name" varchar(255) DEFAULT '' NOT NULL,
	"qty" integer NOT NULL,
	"imeis" text DEFAULT '[]' NOT NULL,
	"amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "distributors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"contact" varchar(255) DEFAULT '' NOT NULL,
	"phone" varchar(50) DEFAULT '' NOT NULL,
	"region" varchar(255) DEFAULT '' NOT NULL,
	"level" varchar(64) DEFAULT '' NOT NULL,
	"settle_mode" varchar(16) DEFAULT 'cash' NOT NULL,
	"credit_days" integer DEFAULT 0 NOT NULL,
	"partner_id" uuid,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expense_budgets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"category_id" uuid,
	"category_name" varchar(30) DEFAULT '' NOT NULL,
	"month" varchar(7) NOT NULL,
	"budget" numeric(12, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expense_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(30) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expenses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid,
	"category_id" uuid,
	"category_name" varchar(30) DEFAULT '' NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"account_id" uuid,
	"expense_date" varchar(10) DEFAULT '' NOT NULL,
	"amortize_months" integer DEFAULT 1 NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"status" varchar(16) DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fin_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(40) NOT NULL,
	"kind" varchar(16) DEFAULT '现金' NOT NULL,
	"opening" numeric(12, 2) DEFAULT '0' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fin_anomalies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid,
	"flow_id" uuid,
	"doc_no" varchar(40) DEFAULT '' NOT NULL,
	"refund_category" varchar(30) DEFAULT '' NOT NULL,
	"amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"submitter_name" varchar(60) DEFAULT '' NOT NULL,
	"auditor_name" varchar(60) DEFAULT '' NOT NULL,
	"refund_method" varchar(30) DEFAULT '' NOT NULL,
	"refund_at" timestamp with time zone,
	"anomaly_note" text DEFAULT '' NOT NULL,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"handler_name" varchar(60) DEFAULT '' NOT NULL,
	"handled_at" timestamp with time zone,
	"handle_note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fin_bills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid,
	"partner_id" uuid,
	"partner_name" varchar(255) DEFAULT '' NOT NULL,
	"kind" varchar(32) NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"settled_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"due_date" varchar(10) DEFAULT '' NOT NULL,
	"source" varchar(32) DEFAULT 'manual' NOT NULL,
	"source_id" uuid,
	"note" text DEFAULT '' NOT NULL,
	"status" varchar(32) DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fin_deposits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid,
	"customer_name" varchar(255) NOT NULL,
	"phone" varchar(50) DEFAULT '' NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"account_id" uuid,
	"status" varchar(32) DEFAULT 'held' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fin_docs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid,
	"doc_type" varchar(16) NOT NULL,
	"doc_no" varchar(64) DEFAULT '' NOT NULL,
	"title" varchar(80) DEFAULT '' NOT NULL,
	"status" varchar(16) DEFAULT 'draft' NOT NULL,
	"printed" boolean DEFAULT false NOT NULL,
	"amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"fee" numeric(12, 2) DEFAULT '0' NOT NULL,
	"account_id" uuid,
	"partner_type" varchar(20) DEFAULT '' NOT NULL,
	"partner_id" uuid,
	"partner_name" varchar(60) DEFAULT '' NOT NULL,
	"profit_loss_type" varchar(30) DEFAULT '' NOT NULL,
	"cash_flow_item" varchar(40) DEFAULT '' NOT NULL,
	"subject_code" varchar(20) DEFAULT '' NOT NULL,
	"subject_name" varchar(60) DEFAULT '' NOT NULL,
	"biz_type" varchar(30) DEFAULT '' NOT NULL,
	"biz_no" varchar(40) DEFAULT '' NOT NULL,
	"submit_dept" varchar(60) DEFAULT '' NOT NULL,
	"belong_dept" varchar(60) DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"payee_name" varchar(40) DEFAULT '' NOT NULL,
	"payee_bank_card" varchar(40) DEFAULT '' NOT NULL,
	"payee_bank" varchar(60) DEFAULT '' NOT NULL,
	"pay_note" varchar(120) DEFAULT '' NOT NULL,
	"from_account_id" uuid,
	"to_account_id" uuid,
	"pay_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"recv_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"category" varchar(30) DEFAULT '' NOT NULL,
	"adjust_type" varchar(20) DEFAULT '' NOT NULL,
	"debit_subject" varchar(60) DEFAULT '' NOT NULL,
	"credit_subject" varchar(60) DEFAULT '' NOT NULL,
	"before_balance" numeric(12, 2) DEFAULT '0' NOT NULL,
	"after_balance" numeric(12, 2) DEFAULT '0' NOT NULL,
	"expense_category" varchar(40) DEFAULT '' NOT NULL,
	"amortize_type" varchar(20) DEFAULT '' NOT NULL,
	"amortize_months" integer DEFAULT 1 NOT NULL,
	"amortized" numeric(12, 2) DEFAULT '0' NOT NULL,
	"stop_amortize" boolean DEFAULT false NOT NULL,
	"payee_method" varchar(30) DEFAULT '' NOT NULL,
	"payee_bank_branch" varchar(60) DEFAULT '' NOT NULL,
	"payee_account_no" varchar(40) DEFAULT '' NOT NULL,
	"payee_account_name" varchar(40) DEFAULT '' NOT NULL,
	"payment_doc_no" varchar(40) DEFAULT '' NOT NULL,
	"hedge_type" varchar(20) DEFAULT '' NOT NULL,
	"partner_a_type" varchar(20) DEFAULT '' NOT NULL,
	"partner_a_id" uuid,
	"partner_a_name" varchar(60) DEFAULT '' NOT NULL,
	"amount_a" numeric(12, 2) DEFAULT '0' NOT NULL,
	"partner_b_type" varchar(20) DEFAULT '' NOT NULL,
	"partner_b_id" uuid,
	"partner_b_name" varchar(60) DEFAULT '' NOT NULL,
	"amount_b" numeric(12, 2) DEFAULT '0' NOT NULL,
	"submitter_name" varchar(60) DEFAULT '' NOT NULL,
	"submitted_at" timestamp with time zone,
	"auditor_name" varchar(60) DEFAULT '' NOT NULL,
	"audited_at" timestamp with time zone,
	"reject_reason" text DEFAULT '' NOT NULL,
	"poster_name" varchar(60) DEFAULT '' NOT NULL,
	"posted_at" timestamp with time zone,
	"redder_name" varchar(60) DEFAULT '' NOT NULL,
	"red_at" timestamp with time zone,
	"current_approver" varchar(60) DEFAULT '' NOT NULL,
	"flow_ids" text DEFAULT '' NOT NULL,
	"posting_json" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fin_flows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid,
	"account_id" uuid,
	"direction" varchar(8) NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"category" varchar(32) NOT NULL,
	"ref_type" varchar(32) DEFAULT '' NOT NULL,
	"ref_id" uuid,
	"ref_label" varchar(255) DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"settled" boolean DEFAULT true NOT NULL,
	"settled_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"settle_state" varchar(16) DEFAULT '' NOT NULL,
	"anomaly" boolean DEFAULT false NOT NULL,
	"anomaly_note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fin_partners" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"kind" varchar(32) DEFAULT 'supplier' NOT NULL,
	"contact" varchar(255) DEFAULT '' NOT NULL,
	"phone" varchar(50) DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"credit_limit" numeric(12, 2) DEFAULT '0' NOT NULL,
	"credit_days" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fin_settlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"flow_id" uuid NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"fee" numeric(12, 2) DEFAULT '0' NOT NULL,
	"account_id" uuid,
	"operator_name" varchar(60) DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"status" varchar(16) DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fin_subjects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" varchar(20) NOT NULL,
	"name" varchar(40) NOT NULL,
	"parent_code" varchar(20) DEFAULT '' NOT NULL,
	"kind" varchar(16) DEFAULT '资产' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fin_writeoffs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"bill_id" uuid NOT NULL,
	"account_id" uuid,
	"amount" numeric(12, 2) NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fixed_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"product_id" uuid,
	"name" varchar(60) NOT NULL,
	"category" varchar(30) DEFAULT '' NOT NULL,
	"purchase_date" varchar(10) DEFAULT '' NOT NULL,
	"original_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"life_years" integer DEFAULT 5 NOT NULL,
	"residual_bp" integer DEFAULT 500 NOT NULL,
	"store_id" uuid NOT NULL,
	"custodian_name" varchar(40) DEFAULT '' NOT NULL,
	"status" varchar(16) DEFAULT 'in_use' NOT NULL,
	"account_id" uuid,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inv_priority_marks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"rule_id" uuid NOT NULL,
	"serial_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inv_priority_marks_rule_serial_unique" UNIQUE("rule_id","serial_id")
);
--> statement-breakpoint
CREATE TABLE "inv_priority_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"title" varchar(60) NOT NULL,
	"category" varchar(30) DEFAULT '' NOT NULL,
	"brand" varchar(30) DEFAULT '' NOT NULL,
	"product_id" uuid,
	"sku_id" varchar(20) DEFAULT '' NOT NULL,
	"imei" varchar(30) DEFAULT '' NOT NULL,
	"store_id" uuid,
	"supplier" varchar(60) DEFAULT '' NOT NULL,
	"cost_ratio_bp" integer,
	"age_op" varchar(8) DEFAULT '' NOT NULL,
	"age_days" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invoice_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(80) NOT NULL,
	"tax_no" varchar(30) DEFAULT '' NOT NULL,
	"bank_name" varchar(60) DEFAULT '' NOT NULL,
	"bank_account" varchar(40) DEFAULT '' NOT NULL,
	"address" varchar(120) DEFAULT '' NOT NULL,
	"phone" varchar(20) DEFAULT '' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"direction" varchar(8) NOT NULL,
	"invoice_no" varchar(40) DEFAULT '' NOT NULL,
	"title" varchar(80) NOT NULL,
	"tax_no" varchar(30) DEFAULT '' NOT NULL,
	"amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"tax" numeric(12, 2) DEFAULT '0' NOT NULL,
	"order_id" uuid,
	"purchase_id" uuid,
	"partner_name" varchar(60) DEFAULT '' NOT NULL,
	"status" varchar(16) DEFAULT '已开票' NOT NULL,
	"issue_date" varchar(10) DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "logistics_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"no" varchar(32) DEFAULT '' NOT NULL,
	"kind" varchar(16) DEFAULT 'custom' NOT NULL,
	"biz_no" varchar(60) DEFAULT '' NOT NULL,
	"from_store_id" uuid,
	"to_store_id" uuid,
	"from_store_name" varchar(60) DEFAULT '' NOT NULL,
	"to_store_name" varchar(60) DEFAULT '' NOT NULL,
	"sender" varchar(30) DEFAULT '' NOT NULL,
	"receiver" varchar(30) DEFAULT '' NOT NULL,
	"receiver_phone" varchar(20) DEFAULT '' NOT NULL,
	"receiver_address" varchar(120) DEFAULT '' NOT NULL,
	"method" varchar(30) DEFAULT '' NOT NULL,
	"tracking_no" varchar(40) DEFAULT '' NOT NULL,
	"fee_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"settle_status" varchar(16) DEFAULT 'unsettled' NOT NULL,
	"express_status" varchar(30) DEFAULT '' NOT NULL,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"submitter" varchar(40) DEFAULT '' NOT NULL,
	"flow_id" uuid,
	"shipped_at" bigint DEFAULT 0 NOT NULL,
	"signed_at" bigint DEFAULT 0 NOT NULL,
	"settled_at" bigint DEFAULT 0 NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member_certs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"kind" varchar(16) DEFAULT 'student' NOT NULL,
	"school_name" varchar(80) DEFAULT '' NOT NULL,
	"cert_no" varchar(40) DEFAULT '' NOT NULL,
	"enroll_date" varchar(10) DEFAULT '' NOT NULL,
	"grad_date" varchar(10) DEFAULT '' NOT NULL,
	"education" varchar(20) DEFAULT '' NOT NULL,
	"company_name" varchar(80) DEFAULT '' NOT NULL,
	"employee_no" varchar(40) DEFAULT '' NOT NULL,
	"cert_date" varchar(10) DEFAULT '' NOT NULL,
	"expire_date" varchar(10) DEFAULT '' NOT NULL,
	"photo_key" varchar(255) DEFAULT '' NOT NULL,
	"photo_url" varchar(500) DEFAULT '' NOT NULL,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"reject_reason" text DEFAULT '' NOT NULL,
	"reviewer" varchar(40) DEFAULT '' NOT NULL,
	"reviewed_at" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member_points_flows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"delta" integer NOT NULL,
	"balance_after" integer NOT NULL,
	"source" varchar(32) DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member_task_defs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" varchar(32) NOT NULL,
	"name" varchar(60) NOT NULL,
	"category" varchar(16) DEFAULT 'basic' NOT NULL,
	"condition_text" text DEFAULT '' NOT NULL,
	"reward_points" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member_task_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"task_def_id" uuid NOT NULL,
	"task_name" varchar(60) DEFAULT '' NOT NULL,
	"category" varchar(16) DEFAULT '' NOT NULL,
	"reward_points" integer DEFAULT 0 NOT NULL,
	"day_key" varchar(10) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mkt_bookings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"booking_no" varchar(64) NOT NULL,
	"member_id" uuid,
	"customer_name" varchar(255) DEFAULT '' NOT NULL,
	"phone" varchar(50) DEFAULT '' NOT NULL,
	"product_id" uuid NOT NULL,
	"product_name" varchar(255) DEFAULT '' NOT NULL,
	"qty" integer DEFAULT 1 NOT NULL,
	"unit_price" numeric(12, 2) DEFAULT '0' NOT NULL,
	"deposit_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"deposit_id" uuid,
	"account_id" uuid,
	"status" varchar(32) DEFAULT 'booked' NOT NULL,
	"order_id" uuid,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mkt_coupons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"rule_code" varchar(64) DEFAULT '' NOT NULL,
	"kind" varchar(16) DEFAULT 'full' NOT NULL,
	"value_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"rate_bp" integer DEFAULT 0 NOT NULL,
	"threshold_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"scope" varchar(16) DEFAULT 'all' NOT NULL,
	"product_id" uuid,
	"category" varchar(64) DEFAULT '' NOT NULL,
	"total_qty" integer DEFAULT 0 NOT NULL,
	"per_member_limit" integer DEFAULT 0 NOT NULL,
	"valid_from" varchar(10) DEFAULT '' NOT NULL,
	"valid_to" varchar(10) DEFAULT '' NOT NULL,
	"claimable" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mkt_flash_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"flash_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"member_id" uuid,
	"qty" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mkt_flash_sales" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"flash_price" numeric(12, 2) NOT NULL,
	"start_at" bigint NOT NULL,
	"end_at" bigint NOT NULL,
	"total_qty" integer DEFAULT 0 NOT NULL,
	"sold_qty" integer DEFAULT 0 NOT NULL,
	"per_member_limit" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mkt_gift_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"trigger_type" varchar(16) DEFAULT 'amount' NOT NULL,
	"product_id" uuid,
	"threshold_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"coupon_id" uuid NOT NULL,
	"gift_qty" integer DEFAULT 1 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mkt_lotteries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"start_at" bigint NOT NULL,
	"end_at" bigint NOT NULL,
	"per_member_limit" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mkt_lottery_draws" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"lottery_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"prize_id" uuid,
	"prize_name" varchar(255) DEFAULT '' NOT NULL,
	"prize_type" varchar(16) DEFAULT 'none' NOT NULL,
	"detail" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mkt_lottery_prizes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"lottery_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"prize_type" varchar(16) DEFAULT 'points' NOT NULL,
	"coupon_id" uuid,
	"product_id" uuid,
	"points" integer DEFAULT 0 NOT NULL,
	"probability_bp" integer DEFAULT 0 NOT NULL,
	"stock_qty" integer DEFAULT 0 NOT NULL,
	"awarded_qty" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mkt_member_coupons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"coupon_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"status" varchar(32) DEFAULT 'unused' NOT NULL,
	"source" varchar(32) DEFAULT 'manual' NOT NULL,
	"source_label" varchar(255) DEFAULT '' NOT NULL,
	"granted_by" varchar(255) DEFAULT '' NOT NULL,
	"used_order_id" uuid,
	"grant_order_id" uuid,
	"used_at" bigint,
	"disabled_at" bigint,
	"disabled_by" varchar(255) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mkt_new_member_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"reward_type" varchar(16) DEFAULT 'coupon' NOT NULL,
	"coupon_id" uuid,
	"coupon_qty" integer DEFAULT 1 NOT NULL,
	"points" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mkt_referral_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"referrer_reward_type" varchar(16) DEFAULT 'points' NOT NULL,
	"referrer_coupon_id" uuid,
	"referrer_points" integer DEFAULT 0 NOT NULL,
	"new_reward_type" varchar(16) DEFAULT 'points' NOT NULL,
	"new_coupon_id" uuid,
	"new_points" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mkt_referrals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"referrer_member_id" uuid NOT NULL,
	"new_member_id" uuid NOT NULL,
	"referrer_reward_label" varchar(500) DEFAULT '' NOT NULL,
	"new_reward_label" varchar(500) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "office_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"supply_id" uuid NOT NULL,
	"supply_name" varchar(60) DEFAULT '' NOT NULL,
	"store_id" uuid NOT NULL,
	"type" varchar(16) DEFAULT 'in' NOT NULL,
	"qty_delta" integer DEFAULT 0 NOT NULL,
	"qty_after" integer DEFAULT 0 NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "office_supplies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"product_id" uuid,
	"name" varchar(60) NOT NULL,
	"spec" varchar(60) DEFAULT '' NOT NULL,
	"store_id" uuid NOT NULL,
	"qty" integer DEFAULT 0 NOT NULL,
	"price_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "office_usages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"supply_id" uuid NOT NULL,
	"supply_name" varchar(60) DEFAULT '' NOT NULL,
	"store_id" uuid NOT NULL,
	"user_name" varchar(40) DEFAULT '' NOT NULL,
	"qty" integer DEFAULT 0 NOT NULL,
	"use_date" varchar(10) DEFAULT '' NOT NULL,
	"purpose" varchar(200) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_check_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(40) NOT NULL,
	"max_score" integer DEFAULT 10 NOT NULL,
	"kind" varchar(16) DEFAULT 'both' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_checkins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"staff_name" varchar(40) DEFAULT '' NOT NULL,
	"place" varchar(100) NOT NULL,
	"purpose" varchar(100) DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_complaints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"member_id" uuid,
	"customer_name" varchar(40) DEFAULT '' NOT NULL,
	"customer_phone" varchar(20) DEFAULT '' NOT NULL,
	"order_id" uuid,
	"order_no" varchar(64) DEFAULT '' NOT NULL,
	"type" varchar(20) DEFAULT '其他' NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"handler_name" varchar(40) DEFAULT '' NOT NULL,
	"result" text DEFAULT '' NOT NULL,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"classification" varchar(16) DEFAULT '' NOT NULL,
	"resp_area" varchar(16) DEFAULT 'store' NOT NULL,
	"deduction_points" numeric(12, 2) DEFAULT '0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_display_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"checker_name" varchar(40) DEFAULT '' NOT NULL,
	"results" text DEFAULT '[]' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_display_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(60) NOT NULL,
	"spec" varchar(60) DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_donations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid,
	"direction" varchar(8) DEFAULT 'in' NOT NULL,
	"person_name" varchar(40) DEFAULT '' NOT NULL,
	"amount_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"account_id" uuid,
	"reason" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_incentive_payouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"plan_name" varchar(40) DEFAULT '' NOT NULL,
	"store_id" uuid,
	"staff_name" varchar(40) DEFAULT '' NOT NULL,
	"period" varchar(7) DEFAULT '' NOT NULL,
	"metric_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"metric_qty" integer DEFAULT 0 NOT NULL,
	"amount_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"account_id" uuid,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_incentive_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(40) NOT NULL,
	"basis" varchar(16) DEFAULT 'sales' NOT NULL,
	"mode" varchar(16) DEFAULT 'flat' NOT NULL,
	"threshold_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"threshold_qty" integer DEFAULT 0 NOT NULL,
	"reward_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"rate_bp" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_inspections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"kind" varchar(16) DEFAULT 'inspect' NOT NULL,
	"inspector_name" varchar(40) DEFAULT '' NOT NULL,
	"items" text DEFAULT '[]' NOT NULL,
	"total_score" integer DEFAULT 0 NOT NULL,
	"max_score" integer DEFAULT 0 NOT NULL,
	"issues" text DEFAULT '' NOT NULL,
	"reviewer_name" varchar(40) DEFAULT '' NOT NULL,
	"reviewed_at" bigint,
	"review_result" varchar(16) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_leaves" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"staff_name" varchar(40) DEFAULT '' NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"start_at" bigint NOT NULL,
	"end_at" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_parttimers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(40) NOT NULL,
	"phone" varchar(20) DEFAULT '' NOT NULL,
	"skills" varchar(200) DEFAULT '' NOT NULL,
	"available_time" varchar(200) DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_peak_configs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"start_time" varchar(8) DEFAULT '' NOT NULL,
	"end_time" varchar(8) DEFAULT '' NOT NULL,
	"threshold_count" integer DEFAULT 0 NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_pt_activities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"title" varchar(80) NOT NULL,
	"store_id" uuid,
	"work_date" varchar(10) DEFAULT '' NOT NULL,
	"headcount" integer DEFAULT 0 NOT NULL,
	"pay_note" varchar(100) DEFAULT '' NOT NULL,
	"status" varchar(16) DEFAULT 'recruiting' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_rank_configs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"default_deduction_points" numeric(12, 2) DEFAULT '1' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_rectifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"inspection_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"problem" text DEFAULT '' NOT NULL,
	"assignee_name" varchar(40) DEFAULT '' NOT NULL,
	"due_at" bigint,
	"submitted_at" bigint,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"acceptor_name" varchar(40) DEFAULT '' NOT NULL,
	"accepted_at" bigint,
	"accept_result" varchar(16) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_review_tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(20) NOT NULL,
	"sentiment" varchar(16) DEFAULT 'positive' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"member_id" uuid,
	"customer_name" varchar(40) DEFAULT '' NOT NULL,
	"order_id" uuid,
	"order_no" varchar(64) DEFAULT '' NOT NULL,
	"rating" integer DEFAULT 5 NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"tags" text DEFAULT '[]' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"title" varchar(80) NOT NULL,
	"detail" text DEFAULT '' NOT NULL,
	"assignee_name" varchar(40) DEFAULT '' NOT NULL,
	"store_id" uuid,
	"due_at" bigint,
	"status" varchar(16) DEFAULT 'todo' NOT NULL,
	"completed_at" bigint,
	"complete_note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_third_merchants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(60) NOT NULL,
	"channel" varchar(40) DEFAULT '' NOT NULL,
	"contact" varchar(40) DEFAULT '' NOT NULL,
	"phone" varchar(20) DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_third_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"merchant_id" uuid NOT NULL,
	"merchant_name" varchar(60) DEFAULT '' NOT NULL,
	"store_id" uuid,
	"external_no" varchar(60) DEFAULT '' NOT NULL,
	"customer_name" varchar(40) DEFAULT '' NOT NULL,
	"customer_phone" varchar(20) DEFAULT '' NOT NULL,
	"product_desc" varchar(200) DEFAULT '' NOT NULL,
	"amount_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pur_cashbacks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"doc_no" varchar(32) DEFAULT '' NOT NULL,
	"policy_id" uuid,
	"title" varchar(80) DEFAULT '' NOT NULL,
	"store_id" uuid NOT NULL,
	"biz_type" varchar(16) DEFAULT 'rebate' NOT NULL,
	"supplier" varchar(60) DEFAULT '' NOT NULL,
	"product_type" varchar(30) DEFAULT '' NOT NULL,
	"product_id" uuid,
	"sku_id" varchar(64) DEFAULT '' NOT NULL,
	"product_name" varchar(80) DEFAULT '' NOT NULL,
	"spec" varchar(60) DEFAULT '' NOT NULL,
	"brand" varchar(40) DEFAULT '' NOT NULL,
	"serial_no" text DEFAULT '' NOT NULL,
	"unit_adj_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"qty" integer DEFAULT 1 NOT NULL,
	"total_adj_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"hang_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"status" varchar(16) DEFAULT 'draft' NOT NULL,
	"bill_id" uuid,
	"flow_note" text DEFAULT '' NOT NULL,
	"submitter" varchar(40) DEFAULT '' NOT NULL,
	"submitted_at" bigint DEFAULT 0 NOT NULL,
	"audited_at" bigint DEFAULT 0 NOT NULL,
	"processed_at" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pur_hang_confirms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"confirm_no" varchar(32) DEFAULT '' NOT NULL,
	"hang_item_id" uuid NOT NULL,
	"cashback_id" uuid NOT NULL,
	"doc_no" varchar(32) DEFAULT '' NOT NULL,
	"title" varchar(80) DEFAULT '' NOT NULL,
	"store_id" uuid NOT NULL,
	"biz_type" varchar(16) DEFAULT 'rebate' NOT NULL,
	"supplier" varchar(60) DEFAULT '' NOT NULL,
	"product_name" varchar(80) DEFAULT '' NOT NULL,
	"spec" varchar(60) DEFAULT '' NOT NULL,
	"sku_id" varchar(64) DEFAULT '' NOT NULL,
	"qty" integer DEFAULT 1 NOT NULL,
	"imei" varchar(64) DEFAULT '' NOT NULL,
	"hang_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"confirm_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"processed_at" bigint DEFAULT 0 NOT NULL,
	"operator" varchar(40) DEFAULT '' NOT NULL,
	"flow_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pur_hang_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"cashback_id" uuid NOT NULL,
	"doc_no" varchar(32) DEFAULT '' NOT NULL,
	"title" varchar(80) DEFAULT '' NOT NULL,
	"store_id" uuid NOT NULL,
	"biz_type" varchar(16) DEFAULT 'rebate' NOT NULL,
	"supplier" varchar(60) DEFAULT '' NOT NULL,
	"product_type" varchar(30) DEFAULT '' NOT NULL,
	"product_id" uuid,
	"sku_id" varchar(64) DEFAULT '' NOT NULL,
	"product_name" varchar(80) DEFAULT '' NOT NULL,
	"spec" varchar(60) DEFAULT '' NOT NULL,
	"brand" varchar(40) DEFAULT '' NOT NULL,
	"serial_id" uuid,
	"imei" varchar(64) DEFAULT '' NOT NULL,
	"qty" integer DEFAULT 1 NOT NULL,
	"hang_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"confirmed_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"close_diff_yuan" numeric(12, 2) DEFAULT '0' NOT NULL,
	"status" varchar(16) DEFAULT 'open' NOT NULL,
	"submitter" varchar(40) DEFAULT '' NOT NULL,
	"processed_at" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pur_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"policy_no" varchar(32) DEFAULT '' NOT NULL,
	"name" varchar(80) NOT NULL,
	"supplier" varchar(60) DEFAULT '' NOT NULL,
	"stat_supplier" varchar(60) DEFAULT '' NOT NULL,
	"policy_type" varchar(8) DEFAULT 'ST' NOT NULL,
	"kind" varchar(16) DEFAULT 'rebate' NOT NULL,
	"mode" varchar(16) DEFAULT 'fixed' NOT NULL,
	"store_id" uuid,
	"effective_from" varchar(10) DEFAULT '' NOT NULL,
	"effective_to" varchar(10) DEFAULT '' NOT NULL,
	"scope_type" varchar(16) DEFAULT 'product' NOT NULL,
	"scope_value" text DEFAULT '' NOT NULL,
	"product_type" varchar(30) DEFAULT '' NOT NULL,
	"status" varchar(16) DEFAULT 'active' NOT NULL,
	"submitter" varchar(40) DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pur_prepare_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"product_name" varchar(80) DEFAULT '' NOT NULL,
	"spec" varchar(60) DEFAULT '' NOT NULL,
	"sku_id" varchar(64) DEFAULT '' NOT NULL,
	"product_type" varchar(30) DEFAULT '' NOT NULL,
	"order_type" varchar(16) DEFAULT '门店要货' NOT NULL,
	"stat_tag" varchar(40) DEFAULT '' NOT NULL,
	"demand_qty" integer DEFAULT 0 NOT NULL,
	"processed_qty" integer DEFAULT 0 NOT NULL,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"submitter" varchar(40) DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"audit_note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pur_store_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"product_name" varchar(80) DEFAULT '' NOT NULL,
	"spec" varchar(60) DEFAULT '' NOT NULL,
	"sku_id" varchar(64) DEFAULT '' NOT NULL,
	"stat_tag" varchar(40) DEFAULT '' NOT NULL,
	"stock_snapshot" integer DEFAULT 0 NOT NULL,
	"locked_qty" integer DEFAULT 0 NOT NULL,
	"request_qty" integer DEFAULT 1 NOT NULL,
	"approved_qty" integer,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"submitter" varchar(40) DEFAULT '' NOT NULL,
	"auditor" varchar(40) DEFAULT '' NOT NULL,
	"audited_at" bigint DEFAULT 0 NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"audit_note" text DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recycle_cancel_feedbacks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"recycle_order_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"member_id" uuid,
	"member_phone" varchar(50) DEFAULT '' NOT NULL,
	"member_level" varchar(32) DEFAULT '' NOT NULL,
	"order_no" varchar(64) DEFAULT '' NOT NULL,
	"amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"qty" integer DEFAULT 1 NOT NULL,
	"adder_name" varchar(64) DEFAULT '' NOT NULL,
	"ordered_at" timestamp with time zone NOT NULL,
	"feedback_at" timestamp with time zone,
	"recovered" integer,
	"feedback_note" varchar(200) DEFAULT '' NOT NULL,
	"operator_name" varchar(64) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recycle_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"order_no" varchar(64) NOT NULL,
	"brand" varchar(30) DEFAULT '' NOT NULL,
	"model" varchar(60) NOT NULL,
	"imei" varchar(30) NOT NULL,
	"grade" varchar(20) DEFAULT '' NOT NULL,
	"inspection" text DEFAULT '[]' NOT NULL,
	"price" numeric(12, 2) DEFAULT '0' NOT NULL,
	"customer_name" varchar(30) DEFAULT '' NOT NULL,
	"customer_phone" varchar(20) DEFAULT '' NOT NULL,
	"account_id" uuid,
	"status" varchar(32) DEFAULT 'pending' NOT NULL,
	"cancel_reason" varchar(120) DEFAULT '' NOT NULL,
	"source" varchar(32) DEFAULT 'direct' NOT NULL,
	"source_id" uuid,
	"note" varchar(120) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recycle_purchases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"supplier" varchar(60) DEFAULT '' NOT NULL,
	"total_cost" numeric(12, 2) DEFAULT '0' NOT NULL,
	"paid" numeric(12, 2) DEFAULT '0' NOT NULL,
	"unpaid" numeric(12, 2) DEFAULT '0' NOT NULL,
	"due_date" varchar(10) DEFAULT '' NOT NULL,
	"note" varchar(120) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recycle_resales" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"stock_id" uuid NOT NULL,
	"buyer_name" varchar(30) DEFAULT '' NOT NULL,
	"price" numeric(12, 2) DEFAULT '0' NOT NULL,
	"account_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recycle_returns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"stock_id" uuid NOT NULL,
	"reason" varchar(120) DEFAULT '' NOT NULL,
	"refund" numeric(12, 2) DEFAULT '0' NOT NULL,
	"account_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recycle_stock" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"recycle_order_id" uuid,
	"brand" varchar(30) DEFAULT '' NOT NULL,
	"model" varchar(60) DEFAULT '' NOT NULL,
	"imei" varchar(30) NOT NULL,
	"grade" varchar(20) DEFAULT '' NOT NULL,
	"cost" numeric(12, 2) DEFAULT '0' NOT NULL,
	"value" numeric(12, 2) DEFAULT '0' NOT NULL,
	"status" varchar(32) DEFAULT 'in_stock' NOT NULL,
	"product_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recycle_stocktakes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"expected_count" integer DEFAULT 0 NOT NULL,
	"counted_count" integer DEFAULT 0 NOT NULL,
	"diff_note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recycle_transfers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"stock_id" uuid NOT NULL,
	"from_store_id" uuid NOT NULL,
	"to_store_id" uuid NOT NULL,
	"note" varchar(120) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recycle_value_adds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"stock_id" uuid NOT NULL,
	"doc_no" varchar(64) DEFAULT '' NOT NULL,
	"store_id" uuid,
	"status" varchar(32) DEFAULT 'pending' NOT NULL,
	"kind" varchar(20) DEFAULT '维修' NOT NULL,
	"cost" numeric(12, 2) DEFAULT '0' NOT NULL,
	"recycle_cost" numeric(12, 2) DEFAULT '0' NOT NULL,
	"after_cost" numeric(12, 2) DEFAULT '0' NOT NULL,
	"new_value" numeric(12, 2) DEFAULT '0' NOT NULL,
	"part_name" varchar(60) DEFAULT '' NOT NULL,
	"part_serial" varchar(40) DEFAULT '' NOT NULL,
	"part_cost" numeric(12, 2) DEFAULT '0' NOT NULL,
	"account_id" uuid,
	"submitter_name" varchar(64) DEFAULT '' NOT NULL,
	"operator_name" varchar(64) DEFAULT '' NOT NULL,
	"operated_at" timestamp with time zone,
	"note" varchar(120) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "report_configs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"dimension" varchar(32) DEFAULT 'store' NOT NULL,
	"metrics" text DEFAULT 'sales,qty,gross,avg' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "report_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"stat_item_ids" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "report_stat_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"metric" varchar(32) DEFAULT 'sales' NOT NULL,
	"sync_to_task" boolean DEFAULT false NOT NULL,
	"order_source" varchar(32) DEFAULT '' NOT NULL,
	"activity_type" varchar(32) DEFAULT '' NOT NULL,
	"product_type" varchar(32) DEFAULT '' NOT NULL,
	"exclude_staff" boolean DEFAULT false NOT NULL,
	"exclude_points_only" boolean DEFAULT false NOT NULL,
	"exclude_coupon" boolean DEFAULT false NOT NULL,
	"exclude_refund" boolean DEFAULT false NOT NULL,
	"stat_tag" varchar(255) DEFAULT '' NOT NULL,
	"category" varchar(255) DEFAULT '' NOT NULL,
	"brand" varchar(255) DEFAULT '' NOT NULL,
	"product_ids" text DEFAULT '' NOT NULL,
	"sku_ids" text DEFAULT '' NOT NULL,
	"exclude_product_ids" text DEFAULT '' NOT NULL,
	"exclude_sku_ids" text DEFAULT '' NOT NULL,
	"task_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rv_configs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" varchar(16) DEFAULT 'source' NOT NULL,
	"name" varchar(60) NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rv_details" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"member_id" uuid,
	"member_name" varchar(40) DEFAULT '' NOT NULL,
	"phone" varchar(20) DEFAULT '' NOT NULL,
	"store_id" uuid,
	"store_name" varchar(60) DEFAULT '' NOT NULL,
	"visitor" varchar(30) DEFAULT '' NOT NULL,
	"visited_at" bigint DEFAULT 0 NOT NULL,
	"result" text DEFAULT '' NOT NULL,
	"converted" boolean DEFAULT false NOT NULL,
	"intent_level" varchar(30) DEFAULT '' NOT NULL,
	"tags" varchar(200) DEFAULT '' NOT NULL,
	"visit_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rv_schedule_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(60) NOT NULL,
	"cycle_text" varchar(60) DEFAULT '' NOT NULL,
	"source_name" varchar(60) DEFAULT '' NOT NULL,
	"script_name" varchar(60) DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rv_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(80) NOT NULL,
	"type" varchar(16) DEFAULT 'intent' NOT NULL,
	"source_name" varchar(60) DEFAULT '' NOT NULL,
	"script_name" varchar(60) DEFAULT '' NOT NULL,
	"valid_from" varchar(10) DEFAULT '' NOT NULL,
	"valid_to" varchar(10) DEFAULT '' NOT NULL,
	"status" varchar(16) DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "safety_stock_configs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"product_name" varchar(80) DEFAULT '' NOT NULL,
	"spec" varchar(60) DEFAULT '' NOT NULL,
	"sku_id" varchar(64) DEFAULT '' NOT NULL,
	"safety_qty" integer DEFAULT 0 NOT NULL,
	"note" varchar(120) DEFAULT '' NOT NULL,
	"updated_at" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "safety_stock_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"config_id" uuid,
	"store_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"product_name" varchar(80) DEFAULT '' NOT NULL,
	"spec" varchar(60) DEFAULT '' NOT NULL,
	"action" varchar(16) DEFAULT 'create' NOT NULL,
	"safety_qty" integer DEFAULT 0 NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"operator" varchar(40) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "subsidy_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"kind" varchar(64) DEFAULT '其他' NOT NULL,
	"blob_key" text NOT NULL,
	"file_name" varchar(255) DEFAULT '' NOT NULL,
	"review_status" varchar(32) DEFAULT 'pending' NOT NULL,
	"review_note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "subsidy_auto_invoice_configs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"template_name" varchar(255) NOT NULL,
	"auto_mode" varchar(16) DEFAULT 'none' NOT NULL,
	"invoice_type" varchar(64) DEFAULT '' NOT NULL,
	"invoice_template" varchar(500) DEFAULT '' NOT NULL,
	"cashier_method_id" uuid,
	"cashier_method_name" varchar(255) DEFAULT '' NOT NULL,
	"product_category" varchar(255) DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "subsidy_cashier_methods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"cashier_type" varchar(64) DEFAULT '' NOT NULL,
	"name" varchar(255) NOT NULL,
	"invoice_profile_name" varchar(255) DEFAULT '' NOT NULL,
	"barcode_check" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "subsidy_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"order_no" varchar(64) NOT NULL,
	"customer_name" varchar(255) NOT NULL,
	"id_card" varchar(64) DEFAULT '' NOT NULL,
	"phone" varchar(50) DEFAULT '' NOT NULL,
	"product_id" uuid,
	"product_name" varchar(255) DEFAULT '' NOT NULL,
	"imei" varchar(64) DEFAULT '' NOT NULL,
	"price" numeric(12, 2) DEFAULT '0' NOT NULL,
	"subsidy_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"paid_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"subsidy_type" varchar(64) DEFAULT '' NOT NULL,
	"policy_id" uuid,
	"policy_name" varchar(255) DEFAULT '' NOT NULL,
	"linked_order_id" uuid,
	"cashier_method_id" uuid,
	"cashier_method_name" varchar(255) DEFAULT '' NOT NULL,
	"cashier_type" varchar(64) DEFAULT '' NOT NULL,
	"settle_status" varchar(32) DEFAULT 'unsettled' NOT NULL,
	"declare_status" varchar(32) DEFAULT 'undeclared' NOT NULL,
	"address" varchar(500) DEFAULT '' NOT NULL,
	"staff_name" varchar(255) DEFAULT '' NOT NULL,
	"status" varchar(32) DEFAULT 'draft' NOT NULL,
	"reject_reason" text DEFAULT '' NOT NULL,
	"bill_id" uuid,
	"account_id" uuid,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "subsidy_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"subsidy_type" varchar(64) DEFAULT '' NOT NULL,
	"mode" varchar(16) DEFAULT 'percent' NOT NULL,
	"rate_bp" integer DEFAULT 0 NOT NULL,
	"fixed_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"cap_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"categories" varchar(500) DEFAULT '' NOT NULL,
	"valid_from" varchar(10) DEFAULT '' NOT NULL,
	"valid_to" varchar(10) DEFAULT '' NOT NULL,
	"per_customer_limit" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "subsidy_product_configs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"region" varchar(255) DEFAULT '' NOT NULL,
	"valid_from" varchar(10) DEFAULT '' NOT NULL,
	"valid_to" varchar(10) DEFAULT '' NOT NULL,
	"dimension" varchar(16) DEFAULT 'category' NOT NULL,
	"targets" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "subsidy_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"attach_check" boolean DEFAULT true NOT NULL,
	"sn_check" boolean DEFAULT true NOT NULL,
	"no_premium" boolean DEFAULT true NOT NULL,
	"address_required" boolean DEFAULT true NOT NULL,
	"price_diff_refund" boolean DEFAULT true NOT NULL,
	"discount_refund" boolean DEFAULT true NOT NULL,
	"watermark_camera" boolean DEFAULT false NOT NULL,
	"anomaly_hours" integer DEFAULT 24 NOT NULL,
	"attach_note" varchar(500) DEFAULT '附件需要设备SN码+客户姓名+身份证正反面+手机号码' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trade_ins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"recycle_order_id" uuid NOT NULL,
	"trade_value" numeric(12, 2) DEFAULT '0' NOT NULL,
	"customer_name" varchar(30) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vouchers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"flow_id" uuid,
	"voucher_no" varchar(64) NOT NULL,
	"subject_code" varchar(20) DEFAULT '' NOT NULL,
	"subject_name" varchar(40) DEFAULT '' NOT NULL,
	"counter_code" varchar(20) DEFAULT '' NOT NULL,
	"counter_name" varchar(40) DEFAULT '' NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"debit" numeric(12, 2) DEFAULT '0' NOT NULL,
	"credit" numeric(12, 2) DEFAULT '0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "as_discount_rules" ADD CONSTRAINT "as_discount_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "as_factory_orders" ADD CONSTRAINT "as_factory_orders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "as_old_part_sales" ADD CONSTRAINT "as_old_part_sales_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "as_old_parts" ADD CONSTRAINT "as_old_parts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "as_orders" ADD CONSTRAINT "as_orders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "as_price_payouts" ADD CONSTRAINT "as_price_payouts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "as_price_rules" ADD CONSTRAINT "as_price_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "as_quotes" ADD CONSTRAINT "as_quotes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "as_transfers" ADD CONSTRAINT "as_transfers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "asset_changes" ADD CONSTRAINT "asset_changes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "asset_depreciations" ADD CONSTRAINT "asset_depreciations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "asset_products" ADD CONSTRAINT "asset_products_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "asset_sales" ADD CONSTRAINT "asset_sales_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "carrier_channels" ADD CONSTRAINT "carrier_channels_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "carrier_commission_rules" ADD CONSTRAINT "carrier_commission_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "carrier_configs" ADD CONSTRAINT "carrier_configs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "carrier_orders" ADD CONSTRAINT "carrier_orders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "carrier_plan_users" ADD CONSTRAINT "carrier_plan_users_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "carrier_plans" ADD CONSTRAINT "carrier_plans_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "carrier_rewards" ADD CONSTRAINT "carrier_rewards_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "carrier_rule_categories" ADD CONSTRAINT "carrier_rule_categories_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "carrier_schemes" ADD CONSTRAINT "carrier_schemes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "carrier_targets" ADD CONSTRAINT "carrier_targets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "carrier_worker_nos" ADD CONSTRAINT "carrier_worker_nos_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dist_exchanges" ADD CONSTRAINT "dist_exchanges_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dist_orders" ADD CONSTRAINT "dist_orders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dist_price_protections" ADD CONSTRAINT "dist_price_protections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dist_rebate_rules" ADD CONSTRAINT "dist_rebate_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dist_rebates" ADD CONSTRAINT "dist_rebates_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dist_returns" ADD CONSTRAINT "dist_returns_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "distributors" ADD CONSTRAINT "distributors_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "expense_budgets" ADD CONSTRAINT "expense_budgets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fin_accounts" ADD CONSTRAINT "fin_accounts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fin_anomalies" ADD CONSTRAINT "fin_anomalies_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fin_bills" ADD CONSTRAINT "fin_bills_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fin_deposits" ADD CONSTRAINT "fin_deposits_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fin_docs" ADD CONSTRAINT "fin_docs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fin_flows" ADD CONSTRAINT "fin_flows_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fin_partners" ADD CONSTRAINT "fin_partners_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fin_settlements" ADD CONSTRAINT "fin_settlements_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fin_subjects" ADD CONSTRAINT "fin_subjects_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fin_writeoffs" ADD CONSTRAINT "fin_writeoffs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "inv_priority_marks" ADD CONSTRAINT "inv_priority_marks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "inv_priority_rules" ADD CONSTRAINT "inv_priority_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "invoice_profiles" ADD CONSTRAINT "invoice_profiles_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "logistics_orders" ADD CONSTRAINT "logistics_orders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "member_certs" ADD CONSTRAINT "member_certs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "member_points_flows" ADD CONSTRAINT "member_points_flows_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "member_task_defs" ADD CONSTRAINT "member_task_defs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "member_task_records" ADD CONSTRAINT "member_task_records_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "mkt_bookings" ADD CONSTRAINT "mkt_bookings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "mkt_coupons" ADD CONSTRAINT "mkt_coupons_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "mkt_flash_records" ADD CONSTRAINT "mkt_flash_records_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "mkt_flash_sales" ADD CONSTRAINT "mkt_flash_sales_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "mkt_gift_rules" ADD CONSTRAINT "mkt_gift_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "mkt_lotteries" ADD CONSTRAINT "mkt_lotteries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "mkt_lottery_draws" ADD CONSTRAINT "mkt_lottery_draws_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "mkt_lottery_prizes" ADD CONSTRAINT "mkt_lottery_prizes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "mkt_member_coupons" ADD CONSTRAINT "mkt_member_coupons_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "mkt_new_member_rules" ADD CONSTRAINT "mkt_new_member_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "mkt_referral_rules" ADD CONSTRAINT "mkt_referral_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "mkt_referrals" ADD CONSTRAINT "mkt_referrals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "office_movements" ADD CONSTRAINT "office_movements_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "office_movements" ADD CONSTRAINT "office_movements_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "office_supplies" ADD CONSTRAINT "office_supplies_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "office_supplies" ADD CONSTRAINT "office_supplies_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "office_usages" ADD CONSTRAINT "office_usages_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "office_usages" ADD CONSTRAINT "office_usages_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_check_items" ADD CONSTRAINT "ops_check_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_checkins" ADD CONSTRAINT "ops_checkins_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_checkins" ADD CONSTRAINT "ops_checkins_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_complaints" ADD CONSTRAINT "ops_complaints_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_complaints" ADD CONSTRAINT "ops_complaints_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_display_checks" ADD CONSTRAINT "ops_display_checks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_display_checks" ADD CONSTRAINT "ops_display_checks_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_display_items" ADD CONSTRAINT "ops_display_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_donations" ADD CONSTRAINT "ops_donations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_incentive_payouts" ADD CONSTRAINT "ops_incentive_payouts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_incentive_plans" ADD CONSTRAINT "ops_incentive_plans_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_inspections" ADD CONSTRAINT "ops_inspections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_inspections" ADD CONSTRAINT "ops_inspections_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_leaves" ADD CONSTRAINT "ops_leaves_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_leaves" ADD CONSTRAINT "ops_leaves_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_parttimers" ADD CONSTRAINT "ops_parttimers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_peak_configs" ADD CONSTRAINT "ops_peak_configs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_peak_configs" ADD CONSTRAINT "ops_peak_configs_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_pt_activities" ADD CONSTRAINT "ops_pt_activities_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_rank_configs" ADD CONSTRAINT "ops_rank_configs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_rectifications" ADD CONSTRAINT "ops_rectifications_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_rectifications" ADD CONSTRAINT "ops_rectifications_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_review_tags" ADD CONSTRAINT "ops_review_tags_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_reviews" ADD CONSTRAINT "ops_reviews_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_reviews" ADD CONSTRAINT "ops_reviews_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_tasks" ADD CONSTRAINT "ops_tasks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_third_merchants" ADD CONSTRAINT "ops_third_merchants_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ops_third_orders" ADD CONSTRAINT "ops_third_orders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pur_cashbacks" ADD CONSTRAINT "pur_cashbacks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pur_cashbacks" ADD CONSTRAINT "pur_cashbacks_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pur_hang_confirms" ADD CONSTRAINT "pur_hang_confirms_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pur_hang_confirms" ADD CONSTRAINT "pur_hang_confirms_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pur_hang_items" ADD CONSTRAINT "pur_hang_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pur_hang_items" ADD CONSTRAINT "pur_hang_items_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pur_policies" ADD CONSTRAINT "pur_policies_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pur_prepare_items" ADD CONSTRAINT "pur_prepare_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pur_prepare_items" ADD CONSTRAINT "pur_prepare_items_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pur_store_requests" ADD CONSTRAINT "pur_store_requests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pur_store_requests" ADD CONSTRAINT "pur_store_requests_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "recycle_cancel_feedbacks" ADD CONSTRAINT "recycle_cancel_feedbacks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "recycle_orders" ADD CONSTRAINT "recycle_orders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "recycle_purchases" ADD CONSTRAINT "recycle_purchases_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "recycle_resales" ADD CONSTRAINT "recycle_resales_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "recycle_returns" ADD CONSTRAINT "recycle_returns_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "recycle_stock" ADD CONSTRAINT "recycle_stock_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "recycle_stocktakes" ADD CONSTRAINT "recycle_stocktakes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "recycle_transfers" ADD CONSTRAINT "recycle_transfers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "recycle_value_adds" ADD CONSTRAINT "recycle_value_adds_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "report_configs" ADD CONSTRAINT "report_configs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "report_groups" ADD CONSTRAINT "report_groups_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "report_stat_items" ADD CONSTRAINT "report_stat_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "rv_configs" ADD CONSTRAINT "rv_configs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "rv_details" ADD CONSTRAINT "rv_details_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "rv_schedule_rules" ADD CONSTRAINT "rv_schedule_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "rv_tasks" ADD CONSTRAINT "rv_tasks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "safety_stock_configs" ADD CONSTRAINT "safety_stock_configs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "safety_stock_configs" ADD CONSTRAINT "safety_stock_configs_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "safety_stock_history" ADD CONSTRAINT "safety_stock_history_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subsidy_attachments" ADD CONSTRAINT "subsidy_attachments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subsidy_auto_invoice_configs" ADD CONSTRAINT "subsidy_auto_invoice_configs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subsidy_cashier_methods" ADD CONSTRAINT "subsidy_cashier_methods_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subsidy_orders" ADD CONSTRAINT "subsidy_orders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subsidy_policies" ADD CONSTRAINT "subsidy_policies_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subsidy_product_configs" ADD CONSTRAINT "subsidy_product_configs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subsidy_rules" ADD CONSTRAINT "subsidy_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "trade_ins" ADD CONSTRAINT "trade_ins_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "region" varchar(255);
--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "district" varchar(255);
--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "employee_no" varchar(64);
--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "recog_code" varchar(64);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "coupon_amount" numeric(12, 2) DEFAULT '0' NOT NULL;
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "deposit_amount" numeric(12, 2) DEFAULT '0' NOT NULL;
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "trade_in_cents" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "staff_name" varchar(255);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "staff_code" varchar(64);
--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "gender" varchar(16) DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "birthday" varchar(10) DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "source" varchar(64) DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "address" text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "tags" text DEFAULT '' NOT NULL;
--> statement-breakpoint
