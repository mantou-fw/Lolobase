CREATE TABLE "docs_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"page_id" uuid,
	"page_path" text DEFAULT '' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reader_escalations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"question" text NOT NULL,
	"page_path" text DEFAULT '' NOT NULL,
	"page_url" text DEFAULT '' NOT NULL,
	"contact" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "doc_chunks" ADD COLUMN "page_path" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "doc_chunks" ADD COLUMN "heading" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "doc_chunks" ADD COLUMN "anchor" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "doc_chunks" ADD COLUMN "content_hash" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "docs_events" ADD CONSTRAINT "docs_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "docs_events" ADD CONSTRAINT "docs_events_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reader_escalations" ADD CONSTRAINT "reader_escalations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "docs_events_workspace_type_created_idx" ON "docs_events" USING btree ("workspace_id","event_type","created_at");--> statement-breakpoint
CREATE INDEX "docs_events_workspace_page_idx" ON "docs_events" USING btree ("workspace_id","page_id");--> statement-breakpoint
CREATE INDEX "reader_escalations_workspace_created_idx" ON "reader_escalations" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "doc_chunks_workspace_page_path_idx" ON "doc_chunks" USING btree ("workspace_id","page_path");