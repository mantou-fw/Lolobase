ALTER TABLE "github_sync_state" ADD COLUMN "resync_required" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "github_sync_state" ADD COLUMN "resync_reason" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "github_webhook_deliveries" ADD COLUMN "status" text DEFAULT 'processing' NOT NULL;--> statement-breakpoint
ALTER TABLE "github_webhook_deliveries" ADD COLUMN "claimed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "github_webhook_deliveries" ADD COLUMN "completed_at" timestamp with time zone;