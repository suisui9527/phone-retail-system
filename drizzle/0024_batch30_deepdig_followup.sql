ALTER TABLE "mkt_flash_sales" ADD COLUMN "allow_points" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "carrier_rewards" ADD COLUMN "actual_reward" numeric(12, 2);
