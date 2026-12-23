-- E16 Part 2 (T-20261223-05): PostgreSQL Row-Level Security for every
-- tenant-scoped table. Idempotent.

DO $$
DECLARE
	tbl text;
	policy_expr text;
	tenant_tables text[] := ARRAY[
		'workspaces', 'settings', 'folders', 'pages', 'page_versions',
		'page_links', 'tags', 'page_tags', 'comments', 'approvals', 'assets',
		'drawings', 'notes', 'kanban_boards', 'kanban_columns', 'kanban_tasks',
		'mcp_tokens', 'doc_chunks', 'reader_escalations', 'docs_events',
		'search_analytics', 'sessions', 'workspace_members', 'roles'
	];
BEGIN
	FOREACH tbl IN ARRAY tenant_tables LOOP
		IF tbl = 'roles' THEN
			-- Global system roles (workspace_id IS NULL) are shared across tenants.
			policy_expr := '(organization_id IS NULL OR organization_id = current_setting(''app.org_id'', true)::uuid)';
		ELSE
			policy_expr := 'organization_id = current_setting(''app.org_id'', true)::uuid';
		END IF;
		EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
		EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
		EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', tbl);
		EXECUTE format(
			'CREATE POLICY tenant_isolation ON %I FOR ALL USING (%s) WITH CHECK (%s)',
			tbl, policy_expr, policy_expr
		);
	END LOOP;
END $$;--> statement-breakpoint

-- Keep pages trigram GIN plans usable under RLS (the workspace_id indexes
-- remain for tenant-scoped page queries).
DROP INDEX IF EXISTS pages_organization_idx;--> statement-breakpoint

-- Prefer pgvector iterative index scans when tenant/RLS filters are applied
-- (prevents HNSW post-filter under-return on multi-tenant indexes). Best-effort
-- because the migration role may not own the database in managed PostgreSQL.
DO $$
BEGIN
	EXECUTE format('ALTER DATABASE %I SET hnsw.iterative_scan = relaxed_order', current_database());
EXCEPTION
	WHEN insufficient_privilege THEN
		NULL;
END $$;
