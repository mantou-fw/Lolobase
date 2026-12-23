import { AsyncLocalStorage } from 'node:async_hooks';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { ExtractTablesWithRelations } from 'drizzle-orm';
import type { PgTransaction } from 'drizzle-orm/pg-core';
import type { NodePgQueryResultHKT } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';
import { getServerConfig, type PgSslMode } from '../config/env.js';
import * as schema from './schema.js';
import { getTenantContext } from './tenant-context.js';

export type Database = NodePgDatabase<typeof schema>;
export type DbTransaction = PgTransaction<
	NodePgQueryResultHKT,
	typeof schema,
	ExtractTablesWithRelations<typeof schema>
>;

interface PgSingletonState {
	pool: Pool | null;
	db: Database | null;
	shutdownInstalled: boolean;
}

interface AuthPgSingletonState {
	pool: Pool | null;
	db: Database | null;
}

const GLOBAL_AUTH_PG_KEY = '__lolobaseAuthPgSingleton' as const;

const GLOBAL_PG_KEY = '__lolobasePgSingleton' as const;
/** Default organization id used as the pool session fallback for single-tenant compatibility. */
export const DEFAULT_SESSION_ORG_ID = '00000000-0000-4000-8000-000000000001';

function getSingletonState(): PgSingletonState {
	const store = globalThis as Record<string, unknown>;
	if (!store[GLOBAL_PG_KEY]) {
		store[GLOBAL_PG_KEY] = {
			pool: null,
			db: null,
			shutdownInstalled: false
		} satisfies PgSingletonState;
	}
	return store[GLOBAL_PG_KEY] as PgSingletonState;
}

function resolveSslSettings(
	mode: PgSslMode,
	databaseUrl: string
): Pick<PoolConfig, 'connectionString' | 'ssl'> {
	switch (mode) {
		case 'disable':
			return { connectionString: databaseUrl, ssl: false };
		case 'require':
			// Encrypt the connection but do not verify the server certificate (libpq sslmode=require).
			return { connectionString: databaseUrl, ssl: { rejectUnauthorized: false } };
		case 'verify-full':
			// Verify both certificate chain and hostname (Node TLS checks servername by default).
			return { connectionString: databaseUrl, ssl: { rejectUnauthorized: true } };
		case 'prefer':
			// Let pg/libpq-style connection string handling try TLS first, then fall back.
			try {
				const url = new URL(databaseUrl);
				url.searchParams.set('sslmode', 'prefer');
				return { connectionString: url.toString(), ssl: undefined };
			} catch {
				return { connectionString: databaseUrl, ssl: undefined };
			}
	}
}

function buildPoolConfig(): PoolConfig {
	const config = getServerConfig();
	const sslSettings = resolveSslSettings(config.pgSslMode, config.databaseUrl);

	return {
		...sslSettings,
		max: config.pgPoolMax,
		idleTimeoutMillis: 30_000,
		connectionTimeoutMillis: 10_000,
		allowExitOnIdle: true,
		application_name: 'lolobase',
		// Session-level fallback tenant for single-org self-host compatibility.
		// Tenant requests override it transaction-locally in withTx() via
		// set_config('app.org_id', ..., true), and PostgreSQL RLS enforces it.
		options: `-c app.org_id=${DEFAULT_SESSION_ORG_ID} -c hnsw.iterative_scan=relaxed_order`
	};
}

function installShutdownHandlers(state: PgSingletonState): void {
	if (state.shutdownInstalled) return;
	state.shutdownInstalled = true;

	// Never register process signal handlers during unit tests (Vitest sets VITEST).
	if (process.env.VITEST || process.env.NODE_ENV === 'test') return;

	for (const signal of ['SIGINT', 'SIGTERM'] as const) {
		const handler = () => {
			void (async () => {
				try {
					const jobs = await import('../jobs/queue.js');
					await jobs.stopJobQueue({ graceful: true, timeout: 5000 });
				} catch {
					// Job queue may not have been started in this process.
				}
				await closePool();
			})().finally(() => {
				process.removeListener(signal, handler);
				try {
					// Re-emit the signal now that our listener is gone so Node's default
					// termination behavior runs after the pool has drained.
					process.kill(process.pid, signal);
				} catch {
					process.exit(1);
				}
			});
		};
		process.once(signal, handler);
	}
}

function getAuthSingletonState(): AuthPgSingletonState {
	const store = globalThis as Record<string, unknown>;
	if (!store[GLOBAL_AUTH_PG_KEY]) {
		store[GLOBAL_AUTH_PG_KEY] = { pool: null, db: null } satisfies AuthPgSingletonState;
	}
	return store[GLOBAL_AUTH_PG_KEY] as AuthPgSingletonState;
}

function buildAuthPoolConfig(): PoolConfig {
	const config = getServerConfig();
	const authDatabaseUrl =
		process.env.BETTER_AUTH_DATABASE_URL?.trim() || config.databaseUrl;
	const sslSettings = resolveSslSettings(config.pgSslMode, authDatabaseUrl);
	return {
		...sslSettings,
		max: Math.max(2, Math.min(4, config.pgPoolMax)),
		idleTimeoutMillis: 30_000,
		connectionTimeoutMillis: 10_000,
		allowExitOnIdle: true,
		application_name: 'lolobase-auth'
	};
}

/**
 * Dedicated Better Auth database pool (separate from the tenant-scoped app
 * pool). Uses BETTER_AUTH_DATABASE_URL when configured so deployments can run
 * auth with a dedicated DB role/connection budget.
 */
export function getAuthPool(): Pool {
	const state = getAuthSingletonState();
	if (state.pool) return state.pool;
	const pool = new Pool(buildAuthPoolConfig());
	pool.on('error', (error) => {
		console.error('[db:auth] Unexpected idle PostgreSQL client error:', error);
	});
	state.pool = pool;
	return pool;
}

export function getAuthDb(): Database {
	const state = getAuthSingletonState();
	if (state.db) return state.db;
	const dbInstance = drizzle(getAuthPool(), { schema });
	state.db = dbInstance;
	return dbInstance;
}

export const authDb: Database = new Proxy({} as Database, {
	get(_target, property) {
		const realDb = getAuthDb();
		const value = Reflect.get(realDb, property, realDb);
		return typeof value === 'function' ? value.bind(realDb) : value;
	}
});

export function getPool(): Pool {
	const state = getSingletonState();
	if (state.pool) return state.pool;

	const pool = new Pool(buildPoolConfig());
	// Idle-client errors are emitted on the pool; log instead of crashing the process.
	pool.on('error', (error) => {
		console.error('[db] Unexpected idle PostgreSQL client error:', error);
	});
	state.pool = pool;
	installShutdownHandlers(state);
	return pool;
}

export function getDb(): Database {
	const state = getSingletonState();
	if (state.db) return state.db;
	const dbInstance = drizzle(getPool(), { schema });
	state.db = dbInstance;
	return dbInstance;
}

/**
 * Returns the transaction bound to the current `withTx()` async context, if
 * any. Drizzle's transaction handle exposes the same query builder surface as
 * the pooled database; callers must never cache it across awaits/requests.
 */
export function getActiveTransaction(): DbTransaction | null {
	return transactionStorage.getStore()?.tx ?? null;
}

/**
 * Returns the executor every repository/query must use so that work performed
 * inside `withTx()` (including via the `db` proxy and `bootstrap.getDb()`)
 * always runs on the active transaction connection. Outside a transaction this
 * is the pooled Drizzle database.
 */
export function getCurrentDb(): Database {
	const active = getActiveTransaction();
	if (active) return active as unknown as Database;
	return getDb();
}

/**
 * Lazy Drizzle database handle for repositories:
 *   import { db } from '../db/client.js';
 *   await db.select().from(pages)...
 * The underlying pool is only constructed on first property access.
 */
export const db: Database = new Proxy({} as Database, {
	get(_target, property) {
		const realDb = getCurrentDb();
		const value = Reflect.get(realDb, property, realDb);
		if (typeof value === 'function') {
			return value.bind(realDb);
		}
		return value;
	}
});

interface TransactionContext {
	tx: DbTransaction;
	savepointCounter: { value: number };
}

const transactionStorage = new AsyncLocalStorage<TransactionContext>();

/**
 * Runs `fn` inside a PostgreSQL transaction. Drizzle issues BEGIN on entry,
 * COMMIT when the callback resolves, and ROLLBACK if it throws or rejects.
 *
 * Nested calls reuse the active transaction and are isolated with SAVEPOINTs
 * instead of opening a second pooled connection (which can deadlock).
 */
export async function withTx<T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T> {
	const existing = transactionStorage.getStore();
	if (existing) {
		const savepoint = `lolobase_sp_${++existing.savepointCounter.value}`;
		await existing.tx.execute(sql.raw(`SAVEPOINT ${savepoint}`));
		try {
			const result = await fn(existing.tx);
			await existing.tx.execute(sql.raw(`RELEASE SAVEPOINT ${savepoint}`));
			return result;
		} catch (error) {
			try {
				await existing.tx.execute(sql.raw(`ROLLBACK TO SAVEPOINT ${savepoint}`));
				await existing.tx.execute(sql.raw(`RELEASE SAVEPOINT ${savepoint}`));
			} catch {
				// Preserve the original nested error; outer transaction can still roll back.
			}
			throw error;
		}
	}
	return getDb().transaction(async (tx) => {
		const txTyped = tx as DbTransaction;
		const context: TransactionContext = {
			tx: txTyped,
			savepointCounter: { value: 0 }
		};
		const tenant = getTenantContext();
		if (tenant?.orgId) {
			// Transaction-local tenant setting consumed by PostgreSQL RLS policies.
			await txTyped.execute(sql`SELECT set_config('app.org_id', ${tenant.orgId}, true)`);
		}
		return transactionStorage.run(context, () => fn(txTyped));
	});
}

/** Opens a trivial query and returns the PostgreSQL server version string. */
export async function checkConnection(): Promise<string> {
	const result = await getPool().query<{ version: string }>('SELECT version() AS version');
	return result.rows[0]?.version ?? '';
}

/** Drains and closes the singleton pool. Safe to call multiple times. */
export async function closePool(): Promise<void> {
	const state = getSingletonState();
	const pool = state.pool;
	state.pool = null;
	state.db = null;
	const authState = getAuthSingletonState();
	const authPool = authState.pool;
	authState.pool = null;
	authState.db = null;
	await Promise.all([pool?.end(), authPool?.end()]);
}
