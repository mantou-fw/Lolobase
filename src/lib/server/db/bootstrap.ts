import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { drizzle } from 'drizzle-orm/node-postgres';
import fs from 'node:fs';
import path from 'node:path';
import { Pool, type PoolConfig } from 'pg';
import * as schema from './schema.js';
import {
	checkConnection,
	DEFAULT_SESSION_ORG_ID,
	getActiveTransaction,
	getDb as getDrizzleDb,
	getPool,
	setDerivedAuthDatabaseUrl,
	type Database
} from './client.js';
import { getServerConfig } from '../config/env.js';
import { seedDatabase, type SeedSummary } from './seed-data.js';

export const REQUIRED_EXTENSIONS = ['pgcrypto', 'pg_trgm', 'vector'] as const;

export interface BootstrapOptions {
	/** Create pgcrypto/pg_trgm/vector extensions before migrating (default: true). */
	createExtensions?: boolean;
	/** Apply Drizzle migrations from `migrationsFolder` (default: true). */
	runMigrations?: boolean;
	/** Seed default workspace, roles, starter pages, tags, and links (default: true). */
	runSeed?: boolean;
	/** Override the migration directory; defaults to PG_MIGRATIONS_DIR or `<cwd>/drizzle`. */
	migrationsFolder?: string;
}

export interface BootstrapResult {
	serverVersion: string;
	migrationsFolder: string;
	extensions: string[];
	seed: SeedSummary | null;
}

interface BootstrapSingletonState {
	bootstrapped: boolean;
	bootstrapPromise: Promise<BootstrapResult> | null;
	result: BootstrapResult | null;
}

const GLOBAL_BOOTSTRAP_KEY = '__lolobasePgBootstrap';

function getSingletonState(): BootstrapSingletonState {
	const store = globalThis as Record<string, unknown>;
	if (!store[GLOBAL_BOOTSTRAP_KEY]) {
		store[GLOBAL_BOOTSTRAP_KEY] = {
			bootstrapped: false,
			bootstrapPromise: null,
			result: null
		} satisfies BootstrapSingletonState;
	}
	return store[GLOBAL_BOOTSTRAP_KEY] as BootstrapSingletonState;
}

function resolveMigrationsFolder(override?: string): string {
	const configured = override?.trim() || process.env.PG_MIGRATIONS_DIR?.trim();
	return configured
		? path.resolve(process.cwd(), configured)
		: path.resolve(process.cwd(), 'drizzle');
}

function assertMigrationsFolderExists(folder: string): void {
	const journalPath = path.join(folder, 'meta', '_journal.json');
	if (!fs.existsSync(journalPath)) {
		throw new Error(
			`Drizzle migrations folder not found or missing meta/_journal.json: ${folder}`
		);
	}
}

/**
 * Migration/seed connection. Uses a dedicated owner/admin role when provided so
 * the runtime DATABASE_URL role never owns tables (and cannot DISABLE RLS).
 */
export function resolveMigrationDatabaseUrl(): string {
	return (
		process.env.MIGRATION_DATABASE_URL?.trim() ||
		process.env.ADMIN_DATABASE_URL?.trim() ||
		process.env.DATABASE_ADMIN_URL?.trim() ||
		process.env.QA_GATE2_ADMIN_DB_URL?.trim() ||
		process.env.DATABASE_URL?.trim() ||
		getServerConfig().databaseUrl
	);
}

export function createMigrationPool(): Pool {
	const config = getServerConfig();
	const url = resolveMigrationDatabaseUrl();
	const ssl = url.startsWith('postgres://') || url.startsWith('postgresql://');
	const poolConfig: PoolConfig = {
		connectionString: url,
		max: 2,
		idleTimeoutMillis: 10_000,
		connectionTimeoutMillis: 10_000,
		allowExitOnIdle: true,
		application_name: 'lolobase-migrate',
		options: `-c app.org_id=${DEFAULT_SESSION_ORG_ID} -c app.migration=on -c app.auth_context=on`,
		...(ssl && config.pgSslMode === 'disable' ? { ssl: false } : {})
	};
	return new Pool(poolConfig);
}

function quoteLiteral(value: string): string {
	return `'${value.replaceAll("'", "''")}'`;
}

function quoteIdent(value: string): string {
	return `"${value.replaceAll('"', '""')}"`;
}

function isValidRoleName(value: string): boolean {
	return /^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(value);
}

function parseUrlUser(rawUrl: string): { username: string; password: string } | null {
	try {
		const parsed = new URL(rawUrl);
		if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') return null;
		return {
			username: decodeURIComponent(parsed.username),
			password: decodeURIComponent(parsed.password)
		};
	} catch {
		return null;
	}
}

function replaceUrlUser(rawUrl: string, newUsername: string): string | null {
	try {
		const parsed = new URL(rawUrl);
		parsed.username = newUsername;
		return parsed.toString();
	} catch {
		return null;
	}
}

async function ensureExtensions(pool: Pool): Promise<string[]> {
	// Avoid requiring superuser/CREATE EXTENSION privileges when a DBA has
	// already installed the extensions: only attempt creation for missing ones.
	const existingResult = await pool.query<{ extname: string }>(
		'SELECT extname FROM pg_extension WHERE extname = ANY($1::text[])',
		[REQUIRED_EXTENSIONS]
	);
	const existing = new Set(existingResult.rows.map((row) => row.extname));

	for (const extension of REQUIRED_EXTENSIONS) {
		if (existing.has(extension)) continue;
		try {
			await pool.query(`CREATE EXTENSION IF NOT EXISTS "${extension}"`);
		} catch (error) {
			// Handle a concurrent install between the check and CREATE.
			const recheck = await pool.query<{ extname: string }>(
				'SELECT extname FROM pg_extension WHERE extname = $1',
				[extension]
			);
			if (recheck.rows.length > 0) continue;

			const detail = error instanceof Error ? error.message : String(error);
			throw new Error(
				`Failed to ensure required PostgreSQL extension "${extension}": ${detail}. ` +
					`Ask a superuser to run CREATE EXTENSION IF NOT EXISTS "${extension}" ` +
					`or grant the database role extension creation privileges.`,
				{ cause: error }
			);
		}
	}

	return [...REQUIRED_EXTENSIONS];
}

async function ensureRoleForAuth(
	pool: Pool,
	roleName: string,
	password: string
): Promise<boolean> {
	if (!isValidRoleName(roleName)) return false;
	const roleAttrs = 'LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE';
	const existing = await pool.query<{ rolsuper: boolean; rolbypassrls: boolean; rolcanlogin: boolean }>(
		'SELECT rolsuper, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname = $1',
		[roleName]
	);
	try {
		if (existing.rows.length === 0) {
			await pool.query(
				`CREATE ROLE ${quoteIdent(roleName)} WITH ${roleAttrs}${
					password ? ` PASSWORD ${quoteLiteral(password)}` : ''
				}`
			);
		} else {
			const row = existing.rows[0]!;
			if (row.rolsuper || row.rolbypassrls || !row.rolcanlogin) {
				await pool.query(`ALTER ROLE ${quoteIdent(roleName)} WITH ${roleAttrs}`);
			}
		}
		return true;
	} catch {
		return false;
	}
}

/**
 * Applies least-privilege grants after migrations. When a distinct auth role is
 * configured/derived, the runtime app role loses access to auth credential and
 * session tables and receives only non-secret columns of `users`; the auth role
 * receives auth-table access (never tenant business tables).
 */
async function applyRuntimeRoleGrants(migrationPool: Pool): Promise<void> {
	const runtimeUrl =
		process.env.DATABASE_URL?.trim() || getServerConfig().databaseUrl;
	const migrationUrl = resolveMigrationDatabaseUrl();
	const runtimeIdentity = parseUrlUser(runtimeUrl);
	if (!runtimeIdentity || !isValidRoleName(runtimeIdentity.username)) return;
	const runtimeRole = runtimeIdentity.username;
	const migrationIdentity = parseUrlUser(migrationUrl);
	const migrationRole = migrationIdentity?.username ?? '';

	const roleCaps = await migrationPool.query<{
		rolsuper: boolean;
		rolcreaterole: boolean;
	}>(
		`SELECT rolsuper, rolcreaterole FROM pg_roles WHERE rolname = current_user`
	);
	const canCreateRole = Boolean(roleCaps.rows[0]?.rolsuper || roleCaps.rows[0]?.rolcreaterole);

	let authRole = runtimeRole;
	let explicitAuthUrl = process.env.BETTER_AUTH_DATABASE_URL?.trim() || '';
	if (explicitAuthUrl) {
		const explicitIdentity = parseUrlUser(explicitAuthUrl);
		if (explicitIdentity && isValidRoleName(explicitIdentity.username)) {
			if (explicitIdentity.username !== runtimeRole) {
				authRole = explicitIdentity.username;
				if (canCreateRole) {
					await ensureRoleForAuth(migrationPool, authRole, explicitIdentity.password);
				}
			} else {
				authRole = runtimeRole;
			}
		}
	} else if (canCreateRole) {
		const candidate = `${runtimeRole}_auth`;
		if (candidate !== runtimeRole && candidate.length <= 63 && isValidRoleName(candidate)) {
			const created = await ensureRoleForAuth(migrationPool, candidate, runtimeIdentity.password);
			if (created) {
				const derived = replaceUrlUser(runtimeUrl, candidate);
				if (derived) {
					authRole = candidate;
					explicitAuthUrl = derived;
				}
			}
		}
	}
	if (explicitAuthUrl && authRole !== runtimeRole) {
		setDerivedAuthDatabaseUrl(explicitAuthUrl);
	} else {
		setDerivedAuthDatabaseUrl(null);
	}
	const authSeparated = authRole !== runtimeRole;
	const runtimeSeparated = runtimeRole !== migrationRole;

	// Tenant-derivation triggers must see the referenced workspace across
	// tenants for validation. With a separate privileged migration role the
	// SECURITY DEFINER owner can read it; in single-role non-superuser mode
	// (owner is subject to FORCE RLS) fall back to SECURITY INVOKER so caller
	// row visibility applies and hidden/cross-tenant workspaces fail closed.
	try {
		await migrationPool.query(
			`ALTER FUNCTION "lolobase_fill_workspace_organization_id"() SECURITY ${
				runtimeSeparated ? 'DEFINER' : 'INVOKER'
			}`
		);
	} catch {
		// Older/local schema without the trigger function.
	}

	const dbName = await migrationPool
		.query<{ current_database: string }>('SELECT current_database()')
		.then((r) => r.rows[0]?.current_database ?? '');
	const rt = quoteIdent(runtimeRole);

	await migrationPool.query(`GRANT USAGE ON SCHEMA public TO ${rt}`);
	if (dbName) {
		try {
			await migrationPool.query(`GRANT CREATE ON DATABASE ${quoteIdent(dbName)} TO ${rt}`);
		} catch {
			// Not critical when migration role lacks grant option.
		}
	}
	await migrationPool.query(
		`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${rt}`
	);
	await migrationPool.query(
		`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${rt}`
	);
	await migrationPool.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${rt}`);
	if (runtimeSeparated) {
		await migrationPool.query(`REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM ${rt}`);
		await migrationPool.query(
			`REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "events" FROM ${rt}`
		);
		await migrationPool.query(`GRANT SELECT, INSERT ON TABLE "events" TO ${rt}`);
	}

	if (authSeparated && runtimeSeparated) {
		// App runtime role must never read/write auth credentials or sessions.
		// Auth tables with RLS stay SELECT-able but return 0 rows for the app
		// role (auth_context off); credential writes are denied at ACL level.
		for (const table of ['account', 'session', 'verification']) {
			await migrationPool.query(
				`REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE ${quoteIdent(table)} FROM ${rt}`
			);
			await migrationPool.query(`GRANT SELECT ON TABLE ${quoteIdent(table)} TO ${rt}`);
		}
		await migrationPool.query(`REVOKE ALL ON TABLE "sessions" FROM ${rt}`);
		await migrationPool.query(`REVOKE ALL ON TABLE "users" FROM ${rt}`);
		await migrationPool.query(
			`GRANT SELECT (id, email, name, role, avatar_color, email_verified, image, created_at, updated_at) ON TABLE "users" TO ${rt}`
		);
		await migrationPool.query(
			`GRANT UPDATE (email, name, role, avatar_color, email_verified, image, updated_at) ON TABLE "users" TO ${rt}`
		);

		const at = quoteIdent(authRole);
		await migrationPool.query(`GRANT USAGE ON SCHEMA public TO ${at}`);
		await migrationPool.query(
			`GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "users", "account", "session", "verification", "sessions", "organizations", "member", "invitation" TO ${at}`
		);
		await migrationPool.query(
			`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${at}`
		);
		await migrationPool.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${at}`);
		// Role-targeted policies for auth tables. The app role loses the
		// GUC-based auth_context bypass entirely so `SET app.auth_context='on'`
		// cannot expose credentials/sessions or cross-org memberships.
		for (const table of ['account', 'session', 'verification']) {
			await migrationPool.query(
				`DROP POLICY IF EXISTS "auth_context_only" ON ${quoteIdent(table)}`
			);
			await migrationPool.query(
				`DROP POLICY IF EXISTS "auth_role_full" ON ${quoteIdent(table)}`
			);
			await migrationPool.query(
				`CREATE POLICY "auth_role_full" ON ${quoteIdent(table)} FOR ALL TO ${at} USING (true) WITH CHECK (true)`
			);
		}
		for (const table of ['member', 'invitation', 'sessions']) {
			await migrationPool.query(
				`DROP POLICY IF EXISTS "auth_role_full" ON ${quoteIdent(table)}`
			);
			await migrationPool.query(
				`CREATE POLICY "auth_role_full" ON ${quoteIdent(table)} FOR ALL TO ${at} USING (true) WITH CHECK (true)`
			);
		}
		for (const table of ['member', 'invitation']) {
			await migrationPool.query(
				`DROP POLICY IF EXISTS "tenant_isolation" ON ${quoteIdent(table)}`
			);
			await migrationPool.query(
				`CREATE POLICY "tenant_isolation" ON ${quoteIdent(table)} FOR ALL USING ("organization_id" = current_setting('app.org_id', true)::uuid) WITH CHECK ("organization_id" = current_setting('app.org_id', true)::uuid)`
			);
		}
		// roles: app role may only write own-organization rows; the migration
		// role (separated admin/owner) retains global system-role maintenance
		// without relying on a user-settable GUC.
		for (const [policy, clause] of [
			[
				'roles_insert_own_org',
				`CREATE POLICY "roles_insert_own_org" ON "roles" FOR INSERT WITH CHECK ("organization_id" IS NOT NULL AND "organization_id" = current_setting('app.org_id', true)::uuid)`
			],
			[
				'roles_update_own_org',
				`CREATE POLICY "roles_update_own_org" ON "roles" FOR UPDATE USING ("organization_id" IS NOT NULL AND "organization_id" = current_setting('app.org_id', true)::uuid) WITH CHECK ("organization_id" IS NOT NULL AND "organization_id" = current_setting('app.org_id', true)::uuid)`
			],
			[
				'roles_delete_own_org',
				`CREATE POLICY "roles_delete_own_org" ON "roles" FOR DELETE USING ("organization_id" IS NOT NULL AND "organization_id" = current_setting('app.org_id', true)::uuid)`
			]
		] as const) {
			await migrationPool.query(`DROP POLICY IF EXISTS "${policy}" ON "roles"`);
			await migrationPool.query(clause);
		}
		await migrationPool.query(`
			CREATE OR REPLACE FUNCTION "lolobase_guard_roles_write"()
			RETURNS trigger
			LANGUAGE plpgsql
			AS $$
			BEGIN
				IF current_user = ${quoteLiteral(migrationRole)} OR (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
					RETURN COALESCE(NEW, OLD);
				END IF;
				IF OLD."organization_id" IS NULL THEN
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
			$$;
		`);
		// MCP bearer lookup before the token's org is known: exact-hash
		// SECURITY DEFINER function instead of a GUC-gated SELECT policy.
		await migrationPool.query(
			`DROP POLICY IF EXISTS "mcp_token_auth_lookup" ON "mcp_tokens"`
		);
		await migrationPool.query(`
			CREATE OR REPLACE FUNCTION "lolobase_resolve_mcp_token"(p_token_hash text)
			RETURNS TABLE (
				id uuid,
				workspace_id uuid,
				organization_id uuid,
				user_id uuid,
				owner_name text,
				name text,
				token_hash text,
				key_prefix text,
				key_tail text,
				scopes jsonb,
				expires_at timestamptz,
				last_used_at timestamptz,
				is_revoked boolean,
				created_at timestamptz,
				workspace_slug text
			)
			LANGUAGE sql
			SECURITY DEFINER
			SET search_path = public
			AS $$
				SELECT t.id, t.workspace_id, t.organization_id, t.user_id,
				       t.owner_name, t.name, t.token_hash, t.key_prefix, t.key_tail,
				       t.scopes, t.expires_at, t.last_used_at, t.is_revoked, t.created_at,
				       w.slug
				FROM "mcp_tokens" t
				INNER JOIN "workspaces" w ON w.id = t.workspace_id
				WHERE t.token_hash = p_token_hash
				LIMIT 1;
			$$;
		`);
	} else if (migrationRole === runtimeRole) {
		// Single-role local fallback keeps existing behavior usable.
		await migrationPool.query(
			`GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA public TO ${rt}`
		);
	} else {
		await migrationPool.query(
			`GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "users", "account", "session", "verification", "sessions", "organizations", "member", "invitation" TO ${rt}`
		);
	}
}

export const BOOTSTRAP_ADVISORY_LOCK_KEY = 20261222;

async function runBootstrap(options: BootstrapOptions): Promise<BootstrapResult> {
	const migrationPool = createMigrationPool();
	try {
		const lockClient = await migrationPool.connect();
		try {
			// Cross-process advisory lock held on one dedicated connection for the
			// full migrate + seed sequence; released even on failure.
			await lockClient.query('SELECT pg_advisory_lock($1::bigint)', [
				BOOTSTRAP_ADVISORY_LOCK_KEY
			]);
			try {
				const serverVersion = await checkConnection();

				const extensions =
					options.createExtensions === false
						? []
						: await ensureExtensions(migrationPool);

				const migrationsFolder = resolveMigrationsFolder(options.migrationsFolder);
				const migrationDb = drizzle(migrationPool, { schema });
				if (options.runMigrations !== false) {
					assertMigrationsFolderExists(migrationsFolder);
					await migrate(migrationDb, { migrationsFolder });
				}

				let seed: SeedSummary | null = null;
				if (options.runSeed !== false) {
					seed = await seedDatabase(migrationDb);
				}

				await applyRuntimeRoleGrants(migrationPool);

				return {
					serverVersion,
					migrationsFolder,
					extensions,
					seed
				};
			} finally {
				try {
					await lockClient.query('SELECT pg_advisory_unlock($1::bigint)', [
						BOOTSTRAP_ADVISORY_LOCK_KEY
					]);
				} catch {
					// Connection release below also frees the session lock.
				}
			}
		} finally {
			lockClient.release();
		}
	} finally {
		await migrationPool.end().catch(() => undefined);
	}
}

/**
 * Verifies PostgreSQL connectivity, creates required extensions, applies Drizzle
 * migrations, and seeds idempotent baseline data. Concurrent callers share one
 * in-flight promise; failures clear it so a later call can retry.
 */
export async function bootstrapDb(options: BootstrapOptions = {}): Promise<BootstrapResult> {
	const state = getSingletonState();
	if (state.bootstrapped && state.result) return state.result;
	if (state.bootstrapPromise) return state.bootstrapPromise;

	state.bootstrapPromise = runBootstrap(options)
		.then((result) => {
			state.bootstrapped = true;
			state.result = result;
			return result;
		})
		.finally(() => {
			state.bootstrapPromise = null;
		});

	return state.bootstrapPromise;
}

export function isDbBootstrapped(): boolean {
	return getSingletonState().bootstrapped;
}

export function markDbBootstrapped(value: boolean): void {
	const state = getSingletonState();
	state.bootstrapped = value;
	if (!value) {
		state.result = null;
	}
}

/** Test helper: clears bootstrap memoization without touching the pool. */
export function resetBootstrapState(): void {
	const state = getSingletonState();
	state.bootstrapped = false;
	state.bootstrapPromise = null;
	state.result = null;
}

/**
 * Returns the Drizzle database handle after ensuring bootstrap has run.
 * Inside `withTx()` this returns the active transaction so repository calls
 * remain on the same connection as the caller's transaction (required for
 * transaction-local settings such as `set_config('app.org_id', ..., true)`
 * and row-level security).
 */
export async function getDb(): Promise<Database> {
	if (!isDbBootstrapped()) {
		await bootstrapDb();
	}
	return getActiveTransaction() ?? getDrizzleDb();
}
