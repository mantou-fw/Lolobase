-- E18 (T-20261223-10): content_revision + permission_revision invalidation triggers.
-- Idempotent.

ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "content_revision" bigint DEFAULT 1 NOT NULL;--> statement-breakpoint

CREATE OR REPLACE FUNCTION lolobase_bump_workspace_content_revision()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
	target_workspace uuid;
BEGIN
	IF TG_OP = 'DELETE' THEN
		target_workspace := OLD."workspace_id";
	ELSE
		target_workspace := NEW."workspace_id";
	END IF;
	IF target_workspace IS NOT NULL THEN
		UPDATE "workspaces"
		SET "content_revision" = "content_revision" + 1
		WHERE "id" = target_workspace;
	END IF;
	RETURN NULL;
END;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION lolobase_bump_self_content_revision()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
	UPDATE "workspaces"
	SET "content_revision" = "content_revision" + 1
	WHERE "id" = NEW."id";
	RETURN NULL;
END;
$$;--> statement-breakpoint

-- Pages: insert/update/delete (publish, unpublish, path, visibility, content, delete).
DROP TRIGGER IF EXISTS "trg_pages_content_revision" ON "pages";--> statement-breakpoint
CREATE TRIGGER "trg_pages_content_revision"
	AFTER INSERT OR UPDATE OR DELETE ON "pages"
	FOR EACH ROW EXECUTE FUNCTION lolobase_bump_workspace_content_revision();--> statement-breakpoint

-- Workspace manifest/metadata affecting public docs shell/nav.
DROP TRIGGER IF EXISTS "trg_workspaces_content_revision" ON "workspaces";--> statement-breakpoint
CREATE TRIGGER "trg_workspaces_content_revision"
	AFTER UPDATE OF "docs_manifest", "name", "icon", "home_path", "show_drafts_in_sidebar" ON "workspaces"
	FOR EACH ROW
	WHEN (
		NEW."docs_manifest" IS DISTINCT FROM OLD."docs_manifest" OR
		NEW."name" IS DISTINCT FROM OLD."name" OR
		NEW."icon" IS DISTINCT FROM OLD."icon" OR
		NEW."home_path" IS DISTINCT FROM OLD."home_path" OR
		NEW."show_drafts_in_sidebar" IS DISTINCT FROM OLD."show_drafts_in_sidebar"
	)
	EXECUTE FUNCTION lolobase_bump_self_content_revision();--> statement-breakpoint

-- Docs snippets are stored in settings key `docs-snippets`.
CREATE OR REPLACE FUNCTION lolobase_bump_snippet_content_revision()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
	target_workspace uuid;
BEGIN
	IF TG_OP = 'DELETE' THEN
		target_workspace := OLD."workspace_id";
	ELSE
		target_workspace := NEW."workspace_id";
	END IF;
	IF target_workspace IS NOT NULL AND (CASE WHEN TG_OP = 'DELETE' THEN OLD."key" ELSE NEW."key" END) = 'docs-snippets' THEN
		UPDATE "workspaces"
		SET "content_revision" = "content_revision" + 1
		WHERE "id" = target_workspace;
	END IF;
	RETURN NULL;
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_settings_content_revision" ON "settings";--> statement-breakpoint
CREATE TRIGGER "trg_settings_content_revision"
	AFTER INSERT OR UPDATE OR DELETE ON "settings"
	FOR EACH ROW EXECUTE FUNCTION lolobase_bump_snippet_content_revision();--> statement-breakpoint

-- Asset metadata/status changes (upload completion, delete) invalidate public asset refs.
DROP TRIGGER IF EXISTS "trg_assets_content_revision" ON "assets";--> statement-breakpoint
CREATE TRIGGER "trg_assets_content_revision"
	AFTER UPDATE OR DELETE ON "assets"
	FOR EACH ROW EXECUTE FUNCTION lolobase_bump_workspace_content_revision();--> statement-breakpoint

-- Permission revision triggers (organization-wide).
CREATE OR REPLACE FUNCTION lolobase_bump_org_permission_revision_from_workspace()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
	target_workspace uuid;
	target_org uuid;
BEGIN
	IF TG_OP = 'DELETE' THEN
		target_workspace := OLD."workspace_id";
	ELSE
		target_workspace := NEW."workspace_id";
	END IF;
	IF target_workspace IS NOT NULL THEN
		SELECT "organization_id" INTO target_org FROM "workspaces" WHERE "id" = target_workspace;
		IF target_org IS NOT NULL THEN
			UPDATE "organizations"
			SET "permission_revision" = "permission_revision" + 1
			WHERE "id" = target_org;
		END IF;
	END IF;
	RETURN NULL;
END;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION lolobase_bump_org_permission_revision_from_member()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
	target_org uuid;
BEGIN
	IF TG_OP = 'DELETE' THEN
		target_org := OLD."organization_id";
	ELSE
		target_org := NEW."organization_id";
	END IF;
	IF target_org IS NOT NULL THEN
		UPDATE "organizations"
		SET "permission_revision" = "permission_revision" + 1
		WHERE "id" = target_org;
	END IF;
	RETURN NULL;
END;
$$;--> statement-breakpoint

DROP TRIGGER IF EXISTS "trg_workspace_members_permission_revision" ON "workspace_members";--> statement-breakpoint
CREATE TRIGGER "trg_workspace_members_permission_revision"
	AFTER INSERT OR UPDATE OR DELETE ON "workspace_members"
	FOR EACH ROW EXECUTE FUNCTION lolobase_bump_org_permission_revision_from_workspace();--> statement-breakpoint

DROP TRIGGER IF EXISTS "trg_roles_permission_revision" ON "roles";--> statement-breakpoint
CREATE TRIGGER "trg_roles_permission_revision"
	AFTER INSERT OR UPDATE OR DELETE ON "roles"
	FOR EACH ROW EXECUTE FUNCTION lolobase_bump_org_permission_revision_from_workspace();--> statement-breakpoint

DROP TRIGGER IF EXISTS "trg_member_permission_revision" ON "member";--> statement-breakpoint
CREATE TRIGGER "trg_member_permission_revision"
	AFTER INSERT OR UPDATE OR DELETE ON "member"
	FOR EACH ROW EXECUTE FUNCTION lolobase_bump_org_permission_revision_from_member();--> statement-breakpoint
