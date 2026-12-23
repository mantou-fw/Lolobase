-- E17 (T-20261223-09): asset ObjectStore metadata, status lifecycle and two-phase upload fields.
-- Idempotent.

ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "driver" text DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "object_key" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'ready' NOT NULL;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "sha256" text;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "etag" text;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "ready_at" timestamp with time zone;--> statement-breakpoint

UPDATE "assets"
SET "object_key" = "stored_name"
WHERE "object_key" = '' OR "object_key" IS NULL;--> statement-breakpoint
UPDATE "assets"
SET "ready_at" = coalesce("ready_at", "created_at")
WHERE "status" = 'ready';--> statement-breakpoint

DO $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assets_driver_check') THEN
		ALTER TABLE "assets" ADD CONSTRAINT "assets_driver_check" CHECK ("driver" IN ('local', 's3'));
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assets_status_check') THEN
		ALTER TABLE "assets" ADD CONSTRAINT "assets_status_check" CHECK ("status" IN ('pending', 'ready', 'deleting', 'failed'));
	END IF;
END $$;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "assets_status_idx" ON "assets" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assets_workspace_status_idx" ON "assets" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assets_driver_object_key_idx" ON "assets" USING btree ("driver","object_key");--> statement-breakpoint
