-- Phase 0 E16 Part 1: Better Auth tables, organization plugin tables,
-- organization_id tenant columns + triggers, and workspace slug scoping.
-- Idempotent: safe to re-run against an already-migrated database.

CREATE TABLE IF NOT EXISTS "organizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"logo" text,
	"metadata" text,
	"permission_revision" bigint DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "metadata" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "organizations_slug_unique" ON "organizations" USING btree ("slug");--> statement-breakpoint

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "email_verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "image" text;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "account" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "account_provider_account_unique" ON "account" USING btree ("provider_id","account_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "account_user_idx" ON "account" USING btree ("user_id");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "session" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
	"active_organization_id" uuid
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "session_token_unique" ON "session" USING btree ("token");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_user_idx" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_expires_idx" ON "session" USING btree ("expires_at");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "verification" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "verification_identifier_idx" ON "verification" USING btree ("identifier");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "member" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE cascade,
	"user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
	"role" text DEFAULT 'member' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "member_organization_user_unique" ON "member" USING btree ("organization_id","user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "member_organization_idx" ON "member" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "member_user_idx" ON "member" USING btree ("user_id");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "invitation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE cascade,
	"email" text NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"inviter_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invitation_organization_idx" ON "invitation" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invitation_email_idx" ON "invitation" USING btree ("email");--> statement-breakpoint

-- Default organization for single-tenant self-host installs and legacy data.
INSERT INTO "organizations" ("id", "name", "slug", "created_at", "updated_at")
VALUES ('00000000-0000-4000-8000-000000000001', 'Lolobase', 'default', now(), now())
ON CONFLICT ("slug") DO NOTHING;--> statement-breakpoint

-- Preserve legacy user password scrypt hashes as Better Auth credential accounts.
INSERT INTO "account" ("id", "account_id", "provider_id", "user_id", "password", "created_at", "updated_at")
SELECT gen_random_uuid(), u."id"::text, 'credential', u."id", u."password_hash", u."created_at", u."updated_at"
FROM "users" u
WHERE u."password_hash" IS NOT NULL AND u."password_hash" <> ''
ON CONFLICT ("provider_id", "account_id") DO NOTHING;--> statement-breakpoint

-- Existing admins become owners of the default organization; other users become members.
INSERT INTO "member" ("id", "organization_id", "user_id", "role", "created_at")
SELECT gen_random_uuid(),
       (SELECT o."id" FROM "organizations" o WHERE o."slug" = 'default' ORDER BY o."created_at" LIMIT 1),
       u."id",
       CASE WHEN lower(u."role") IN ('admin', 'owner') THEN 'owner' ELSE 'member' END,
       u."created_at"
FROM "users" u
WHERE EXISTS (SELECT 1 FROM "organizations" o WHERE o."slug" = 'default')
ON CONFLICT ("organization_id", "user_id") DO NOTHING;--> statement-breakpoint

-- Tenant root gets organization_id and (organization_id, slug) uniqueness.
ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "organization_id" uuid;--> statement-breakpoint
UPDATE "workspaces"
SET "organization_id" = (SELECT o."id" FROM "organizations" o WHERE o."slug" = 'default' ORDER BY o."created_at" LIMIT 1)
WHERE "organization_id" IS NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ALTER COLUMN "organization_id" SET NOT NULL;--> statement-breakpoint
DO $$
BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint WHERE conname = 'workspaces_organization_id_organizations_id_fk'
	) THEN
		ALTER TABLE "workspaces"
			ADD CONSTRAINT "workspaces_organization_id_organizations_id_fk"
			FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE cascade;
	END IF;
END $$;--> statement-breakpoint
DROP INDEX IF EXISTS "workspaces_slug_unique";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "workspaces_organization_slug_unique" ON "workspaces" USING btree ("organization_id","slug");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "workspaces_organization_idx" ON "workspaces" USING btree ("organization_id");--> statement-breakpoint

CREATE OR REPLACE FUNCTION lolobase_fill_workspace_organization_id()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
	workspace_org uuid;
BEGIN
	-- Derive/validate the tenant from the referenced workspace. When the
	-- function runs as a privileged migration owner this sees all tenants;
	-- in single-role mode bootstrap switches it to SECURITY INVOKER, where
	-- RLS limits lookup to the active tenant and cross-tenant references
	-- fail closed with 42501 instead of silently leaving NULL.
	IF NEW."workspace_id" IS NOT NULL THEN
		SELECT w."organization_id" INTO workspace_org
		FROM "workspaces" w WHERE w."id" = NEW."workspace_id";
		IF workspace_org IS NULL THEN
			RAISE EXCEPTION 'new row violates row-level security policy: workspace_id is not accessible in the current tenant' USING ERRCODE = '42501';
		END IF;
		IF NEW."organization_id" IS NULL THEN
			NEW."organization_id" := workspace_org;
		ELSIF NEW."organization_id" <> workspace_org THEN
			RAISE EXCEPTION 'new row violates row-level security policy: organization_id does not match workspace organization' USING ERRCODE = '42501';
		END IF;
	END IF;
	RETURN NEW;
END;
$$;--> statement-breakpoint

-- Add organization_id to every workspace-scoped table, backfill from workspaces,
-- and install a BEFORE INSERT/UPDATE trigger that fills it from workspace_id.
DO $$
DECLARE
	tbl text;
	default_org uuid;
	tenant_tables text[] := ARRAY[
		'settings', 'folders', 'pages', 'page_versions', 'page_links', 'tags',
		'page_tags', 'comments', 'approvals', 'assets', 'drawings', 'notes',
		'kanban_boards', 'kanban_columns', 'kanban_tasks', 'mcp_tokens',
		'doc_chunks', 'reader_escalations', 'docs_events', 'search_analytics',
		'sessions', 'workspace_members', 'roles'
	];
BEGIN
	SELECT o."id" INTO default_org FROM "organizations" o WHERE o."slug" = 'default' ORDER BY o."created_at" LIMIT 1;
	IF default_org IS NULL THEN
		INSERT INTO "organizations" ("id", "name", "slug", "created_at", "updated_at")
		VALUES ('00000000-0000-4000-8000-000000000001', 'Lolobase', 'default', now(), now())
		ON CONFLICT ("slug") DO NOTHING
		RETURNING "id" INTO default_org;
		IF default_org IS NULL THEN
			SELECT o."id" INTO default_org FROM "organizations" o WHERE o."slug" = 'default' LIMIT 1;
		END IF;
	END IF;

	FOREACH tbl IN ARRAY tenant_tables LOOP
		EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS "organization_id" uuid', tbl);
		EXECUTE format(
			'UPDATE %I t SET "organization_id" = coalesce((SELECT w."organization_id" FROM "workspaces" w WHERE w."id" = t."workspace_id"), $1) WHERE t."organization_id" IS NULL AND t."workspace_id" IS NOT NULL',
			tbl
		) USING default_org;
		IF NOT EXISTS (
			SELECT 1 FROM pg_constraint WHERE conname = tbl || '_organization_id_organizations_id_fk'
		) THEN
			EXECUTE format(
				'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE cascade',
				tbl, tbl || '_organization_id_organizations_id_fk'
			);
		END IF;
		IF tbl <> 'roles' THEN
			EXECUTE format('ALTER TABLE %I ALTER COLUMN "organization_id" SET NOT NULL', tbl);
		END IF;
		EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I ("organization_id")', tbl || '_organization_idx', tbl);
		EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', 'trg_' || tbl || '_organization_id', tbl);
		EXECUTE format(
			'CREATE TRIGGER %I BEFORE INSERT OR UPDATE OF "workspace_id" ON %I FOR EACH ROW EXECUTE FUNCTION lolobase_fill_workspace_organization_id()',
			'trg_' || tbl || '_organization_id', tbl
		);
	END LOOP;
END $$;--> statement-breakpoint

