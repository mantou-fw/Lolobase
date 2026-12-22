ALTER TABLE "github_sync_state" ADD COLUMN "resync_sha" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "github_webhook_deliveries" ADD COLUMN "branch" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "github_webhook_deliveries" ADD COLUMN "claim_token" text DEFAULT '' NOT NULL;--> statement-breakpoint
-- Backfill delivery rows created before claim status/token tracking: 0008 gave
-- them status='processing' and claimed_at=now(), which would block retries for
-- five minutes after upgrade. Treat them as legacy completed deliveries.
UPDATE "github_webhook_deliveries"
SET "status" = 'completed',
    "completed_at" = COALESCE("completed_at", "received_at"),
    "claimed_at" = COALESCE("completed_at", "received_at")
WHERE "status" = 'processing' AND "completed_at" IS NULL;