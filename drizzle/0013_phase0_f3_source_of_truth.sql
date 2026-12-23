-- F3 (T-20261223-06): per-workspace exclusive Source of Truth.
-- Idempotent.

ALTER TABLE "workspaces"
	ADD COLUMN IF NOT EXISTS "source_of_truth" text DEFAULT 'database' NOT NULL;--> statement-breakpoint
DO $$
BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint WHERE conname = 'workspaces_source_of_truth_check'
	) THEN
		ALTER TABLE "workspaces"
			ADD CONSTRAINT "workspaces_source_of_truth_check"
			CHECK ("source_of_truth" IN ('database', 'git'));
	END IF;
END $$;
