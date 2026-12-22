CREATE TABLE "github_sync_commits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"repo" text NOT NULL,
	"branch" text NOT NULL,
	"sha" text NOT NULL,
	"commit_at" timestamp with time zone,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "github_sync_state" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"repo" text NOT NULL,
	"branch" text NOT NULL,
	"last_sha" text DEFAULT '' NOT NULL,
	"last_before_sha" text DEFAULT '' NOT NULL,
	"last_commit_at" timestamp with time zone,
	"last_synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "github_webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"delivery_id" text NOT NULL,
	"event" text DEFAULT '' NOT NULL,
	"repo" text DEFAULT '' NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "github_sync_commits_repo_branch_sha_unique" ON "github_sync_commits" USING btree ("repo","branch","sha");--> statement-breakpoint
CREATE INDEX "github_sync_commits_repo_branch_idx" ON "github_sync_commits" USING btree ("repo","branch");--> statement-breakpoint
CREATE UNIQUE INDEX "github_sync_state_repo_branch_unique" ON "github_sync_state" USING btree ("repo","branch");--> statement-breakpoint
CREATE UNIQUE INDEX "github_webhook_deliveries_delivery_id_unique" ON "github_webhook_deliveries" USING btree ("delivery_id");--> statement-breakpoint
CREATE INDEX "github_webhook_deliveries_expires_idx" ON "github_webhook_deliveries" USING btree ("expires_at");