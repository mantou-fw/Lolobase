-- Round-2 Gate 2 hardening (T-20261223-04/05/06/08):
-- - roles least-privilege RLS (global roles read-only; writes only own org)
-- - member/invitation RLS + workspace/org consistency trigger
-- - append-only events (SELECT/INSERT policies only + sanitized legacy meta)
-- - idempotent support for auth-role dynamic policies applied by bootstrap.
-- All statements are idempotent.

-- Token hash lookup before the owning organization is known. Enabled only
-- inside a transaction-local `app.mcp_auth=on` lookup and SELECT-only; normal
-- tenant policy remains authoritative for all other commands.
DROP POLICY IF EXISTS "mcp_token_auth_lookup" ON "mcp_tokens";--> statement-breakpoint
CREATE POLICY "mcp_token_auth_lookup" ON "mcp_tokens"
	FOR SELECT
	USING (current_setting('app.mcp_auth', true) = 'on');--> statement-breakpoint

-- E16.5: legacy native sessions (pre-existing rows or direct inserts without the
-- explicit new-session marker) must not authenticate after Phase 0.
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "legacy_session" boolean NOT NULL DEFAULT true;--> statement-breakpoint

-- Dedicated auth tables are hidden from the runtime app role by RLS; only the
-- dedicated auth pool (which sets app.auth_context=on) may read credentials.
ALTER TABLE "account" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "auth_context_only" ON "account";--> statement-breakpoint
CREATE POLICY "auth_context_only" ON "account"
	FOR ALL
	USING (current_setting('app.auth_context', true) = 'on')
	WITH CHECK (current_setting('app.auth_context', true) = 'on');--> statement-breakpoint
ALTER TABLE "session" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "session" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "auth_context_only" ON "session";--> statement-breakpoint
CREATE POLICY "auth_context_only" ON "session"
	FOR ALL
	USING (current_setting('app.auth_context', true) = 'on')
	WITH CHECK (current_setting('app.auth_context', true) = 'on');--> statement-breakpoint
ALTER TABLE "verification" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "verification" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "auth_context_only" ON "verification";--> statement-breakpoint
CREATE POLICY "auth_context_only" ON "verification"
	FOR ALL
	USING (current_setting('app.auth_context', true) = 'on')
	WITH CHECK (current_setting('app.auth_context', true) = 'on');--> statement-breakpoint

DROP POLICY IF EXISTS "tenant_isolation" ON "roles";--> statement-breakpoint
DROP POLICY IF EXISTS "roles_select_visible" ON "roles";--> statement-breakpoint
DROP POLICY IF EXISTS "roles_insert_own_org" ON "roles";--> statement-breakpoint
DROP POLICY IF EXISTS "roles_update_own_org" ON "roles";--> statement-breakpoint
DROP POLICY IF EXISTS "roles_delete_own_org" ON "roles";--> statement-breakpoint
CREATE POLICY "roles_select_visible" ON "roles"
	FOR SELECT
	USING ("organization_id" IS NULL OR "organization_id" = current_setting('app.org_id', true)::uuid);--> statement-breakpoint
CREATE POLICY "roles_insert_own_org" ON "roles"
	FOR INSERT
	WITH CHECK (
		("organization_id" IS NOT NULL AND "organization_id" = current_setting('app.org_id', true)::uuid)
		OR ("organization_id" IS NULL AND current_setting('app.migration', true) = 'on')
	);--> statement-breakpoint
CREATE POLICY "roles_update_own_org" ON "roles"
	FOR UPDATE
	USING (
		("organization_id" IS NOT NULL AND "organization_id" = current_setting('app.org_id', true)::uuid)
		OR ("organization_id" IS NULL AND current_setting('app.migration', true) = 'on')
	)
	WITH CHECK (
		("organization_id" IS NOT NULL AND "organization_id" = current_setting('app.org_id', true)::uuid)
		OR ("organization_id" IS NULL AND current_setting('app.migration', true) = 'on')
	);--> statement-breakpoint
CREATE POLICY "roles_delete_own_org" ON "roles"
	FOR DELETE
	USING (
		("organization_id" IS NOT NULL AND "organization_id" = current_setting('app.org_id', true)::uuid)
		OR ("organization_id" IS NULL AND current_setting('app.migration', true) = 'on')
	);--> statement-breakpoint

CREATE OR REPLACE FUNCTION "lolobase_guard_roles_write"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF OLD."organization_id" IS NULL THEN
		IF current_setting('app.migration', true) = 'on' THEN
			RETURN COALESCE(NEW, OLD);
		END IF;
		RAISE EXCEPTION 'global system roles are read-only' USING ERRCODE = '42501';
	END IF;
	IF current_setting('app.org_id', true) IS NULL OR current_setting('app.org_id', true) = '' THEN
		RAISE EXCEPTION 'tenant context required for role writes' USING ERRCODE = '42501';
	END IF;
	IF OLD."organization_id" <> current_setting('app.org_id', true)::uuid THEN
		RAISE EXCEPTION 'cross-tenant role writes are not allowed' USING ERRCODE = '42501';
	END IF;
	IF TG_OP = 'UPDATE' AND NEW."organization_id" IS DISTINCT FROM OLD."organization_id" THEN
		RAISE EXCEPTION 'role organization_id cannot change' USING ERRCODE = '42501';
	END IF;
	RETURN COALESCE(NEW, OLD);
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_roles_guard_write" ON "roles";--> statement-breakpoint
CREATE TRIGGER "trg_roles_guard_write"
	BEFORE UPDATE OR DELETE ON "roles"
	FOR EACH ROW EXECUTE FUNCTION "lolobase_guard_roles_write"();--> statement-breakpoint

ALTER TABLE "member" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "member" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "member";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "member"
	FOR ALL
	USING ("organization_id" = current_setting('app.org_id', true)::uuid OR current_setting('app.auth_context', true) = 'on')
	WITH CHECK ("organization_id" = current_setting('app.org_id', true)::uuid OR current_setting('app.auth_context', true) = 'on');--> statement-breakpoint
ALTER TABLE "invitation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "invitation" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "invitation";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "invitation"
	FOR ALL
	USING ("organization_id" = current_setting('app.org_id', true)::uuid OR current_setting('app.auth_context', true) = 'on')
	WITH CHECK ("organization_id" = current_setting('app.org_id', true)::uuid OR current_setting('app.auth_context', true) = 'on');--> statement-breakpoint

-- Enforce workspace_id -> organization_id consistency for every tenant child row.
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

-- Append-only events: SELECT/INSERT policies only; UPDATE/DELETE have no policy.
DROP POLICY IF EXISTS "tenant_isolation" ON "events";--> statement-breakpoint
DROP POLICY IF EXISTS "events_select_tenant" ON "events";--> statement-breakpoint
DROP POLICY IF EXISTS "events_insert_tenant" ON "events";--> statement-breakpoint
CREATE POLICY "events_select_tenant" ON "events"
	FOR SELECT
	USING ("organization_id" = current_setting('app.org_id', true)::uuid);--> statement-breakpoint
CREATE POLICY "events_insert_tenant" ON "events"
	FOR INSERT
	WITH CHECK ("organization_id" = current_setting('app.org_id', true)::uuid);--> statement-breakpoint

-- Recursively strip raw IP keys/values from legacy and future events.meta.
CREATE OR REPLACE FUNCTION "lolobase_sanitize_event_meta"(value jsonb)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
	k text;
	v jsonb;
	result_obj jsonb := '{}'::jsonb;
	result_arr jsonb := '[]'::jsonb;
	lk text;
BEGIN
	IF value IS NULL THEN
		RETURN '{}'::jsonb;
	END IF;
	IF jsonb_typeof(value) = 'object' THEN
		FOR k, v IN SELECT key, value FROM jsonb_each(value) LOOP
			lk := lower(k);
			IF lk IN ('ip','ip_address','ipaddress','client_ip','clientip','remote_address','remoteaddr','x-forwarded-for','x_forwarded_for') OR lk LIKE '%rawip%' OR lk LIKE '%raw_ip%' THEN
				CONTINUE;
			END IF;
			IF jsonb_typeof(v) = 'object' THEN
				result_obj := result_obj || jsonb_build_object(k, "lolobase_sanitize_event_meta"(v));
			ELSIF jsonb_typeof(v) = 'array' THEN
				result_obj := result_obj || jsonb_build_object(k, "lolobase_sanitize_event_meta"(v));
			ELSIF jsonb_typeof(v) = 'string' AND (
				(v #>> '{}') ~ '^\s*(?:\d{1,3}\.){3}\d{1,3}\s*$'
				OR (v #>> '{}') ~ '^[0-9a-fA-F:]{2,39}$' AND (v #>> '{}') LIKE '%:%'
			) THEN
				CONTINUE;
			ELSE
				result_obj := result_obj || jsonb_build_object(k, v);
			END IF;
		END LOOP;
		RETURN result_obj;
	ELSIF jsonb_typeof(value) = 'array' THEN
		FOR v IN SELECT jsonb_array_elements(value) LOOP
			IF jsonb_typeof(v) = 'object' THEN
				result_arr := result_arr || jsonb_build_array("lolobase_sanitize_event_meta"(v));
			ELSIF jsonb_typeof(v) = 'string' AND (
				(v #>> '{}') ~ '^\s*(?:\d{1,3}\.){3}\d{1,3}\s*$'
				OR (v #>> '{}') ~ '^[0-9a-fA-F:]{2,39}$' AND (v #>> '{}') LIKE '%:%'
			) THEN
				CONTINUE;
			ELSE
				result_arr := result_arr || jsonb_build_array(v);
			END IF;
		END LOOP;
		RETURN result_arr;
	ELSE
		RETURN value;
	END IF;
END;
$$;--> statement-breakpoint
UPDATE "events" SET "meta" = "lolobase_sanitize_event_meta"("meta")
WHERE "meta" IS NOT NULL AND "meta" <> '{}'::jsonb AND "meta" <> "lolobase_sanitize_event_meta"("meta");--> statement-breakpoint

-- Resolve a unique workspace slug to its organization for analytics/event
-- attribution when no ambient TenantContext exists. Returns only the owning
-- organization UUID so callers cannot enumerate workspace metadata.
CREATE OR REPLACE FUNCTION "lolobase_resolve_workspace_slug"(p_slug text)
RETURNS TABLE (organization_id uuid)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
	SELECT w.organization_id
	FROM "workspaces" w
	WHERE w.slug = p_slug;
$$;--> statement-breakpoint
