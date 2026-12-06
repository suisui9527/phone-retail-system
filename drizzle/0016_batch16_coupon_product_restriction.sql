ALTER TABLE "mkt_coupons" ADD COLUMN "product_ids" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "mkt_coupons" ADD COLUMN "brand" varchar(255) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "mkt_member_coupons" ADD COLUMN "scope_snap" varchar(16) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "mkt_member_coupons" ADD COLUMN "product_ids_snap" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "mkt_member_coupons" ADD COLUMN "category_snap" varchar(64) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "mkt_member_coupons" ADD COLUMN "brand_snap" varchar(255) DEFAULT '' NOT NULL;