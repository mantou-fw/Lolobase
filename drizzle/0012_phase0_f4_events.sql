-- F4 (T-20261223-08): unified append-only events table + legacy backfill + RLS.
-- Idempotent.

CREATE TABLE IF NOT EXISTS "events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE cascade,
	"workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE cascade,
	"type" text NOT NULL,
	"actor_kind" text DEFAULT 'system' NOT NULL,
	"actor_id" text,
	"path" text DEFAULT '' NOT NULL,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "events_org_workspace_type_created_idx" ON "events" USING btree ("organization_id","workspace_id","type","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "events_org_workspace_created_idx" ON "events" USING btree ("organization_id","workspace_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "events_org_created_idx" ON "events" USING btree ("organization_id","created_at");--> statement-breakpoint

-- Backfill legacy tracked actions (idempotent via deterministic UUID ids).
INSERT INTO "events" ("id", "organization_id", "workspace_id", "type", "actor_kind", "actor_id", "path", "meta", "created_at")
SELECT md5('docs_events:' || e."id"::text)::uuid,
       e."organization_id",
       e."workspace_id",
       e."event_type",
       CASE WHEN e."event_type" = 'mcp_tool_call' THEN 'ai_agent' ELSE 'human' END,
       NULL,
       coalesce(e."page_path", ''),
       coalesce(e."metadata", '{}'::jsonb),
       e."created_at"
FROM "docs_events" e
ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint

INSERT INTO "events" ("id", "organization_id", "workspace_id", "type", "actor_kind", "actor_id", "path", "meta", "created_at")
SELECT md5('reader_escalations:' || r."id"::text)::uuid,
       r."organization_id",
       r."workspace_id",
       'reader_escalation',
       'human',
       NULL,
       coalesce(r."page_path", ''),
       jsonb_build_object('status', r."status"),
       r."created_at"
FROM "reader_escalations" r
ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint

INSERT INTO "events" ("id", "organization_id", "workspace_id", "type", "actor_kind", "actor_id", "path", "meta", "created_at")
SELECT md5('search_analytics:' || s."id"::text)::uuid,
       s."organization_id",
       s."workspace_id",
       'search',
       'human',
       s."user_id"::text,
       '',
       jsonb_build_object(
           'scope', s."scope",
           'resultCount', s."result_count",
           'zeroResult', s."zero_result",
           'durationMs', s."duration_ms"
       ),
       s."created_at"
FROM "search_analytics" s
ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint

ALTER TABLE "events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "events";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "events"
	FOR ALL
	USING ("organization_id" = current_setting('app.org_id', true)::uuid)
	WITH CHECK ("organization_id" = current_setting('app.org_id', true)::uuid);--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_events_organization_id" ON "events";--> statement-breakpoint
CREATE TRIGGER "trg_events_organization_id"
	BEFORE INSERT OR UPDATE OF "workspace_id" ON "events"
	FOR EACH ROW EXECUTE FUNCTION lolobase_fill_workspace_organization_id();
