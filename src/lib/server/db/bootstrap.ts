import { migrate } from 'drizzle-orm/node-postgres/migrator';
import fs from 'node:fs';
import path from 'node:path';
import {
	checkConnection,
	getActiveTransaction,
	getDb as getDrizzleDb,
	getPool,
	type Database
} from './client.js';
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

async function ensureExtensions(): Promise<string[]> {
	const pool = getPool();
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
			// Extension names come from a fixed allowlist, not user input.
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

export const BOOTSTRAP_ADVISORY_LOCK_KEY = 20261222;

async function runBootstrap(options: BootstrapOptions): Promise<BootstrapResult> {
	const lockClient = await getPool().connect();
	try {
		// Cross-process advisory lock held on one dedicated connection for the
		// full migrate + seed sequence; released even on failure.
		await lockClient.query('SELECT pg_advisory_lock($1::bigint)', [
			BOOTSTRAP_ADVISORY_LOCK_KEY
		]);
		try {
			const serverVersion = await checkConnection();

			const extensions =
				options.createExtensions === false ? [] : await ensureExtensions();

			const migrationsFolder = resolveMigrationsFolder(options.migrationsFolder);
			if (options.runMigrations !== false) {
				assertMigrationsFolderExists(migrationsFolder);
				await migrate(getDrizzleDb(), { migrationsFolder });
			}

			let seed: SeedSummary | null = null;
			if (options.runSeed !== false) {
				seed = await seedDatabase(getDrizzleDb());
			}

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
