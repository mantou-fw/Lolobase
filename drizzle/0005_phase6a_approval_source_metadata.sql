ALTER TABLE "approvals" ADD COLUMN "source" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "source_key" text;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "source_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "approvals_workspace_source_key_unique" ON "approvals" USING btree ("workspace_id","source_key") WHERE source_key IS NOT NULL;