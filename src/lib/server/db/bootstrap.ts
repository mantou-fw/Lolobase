import { migrate } from 'drizzle-orm/node-postgres/migrator';
import fs from 'node:fs';
import path from 'node:path';
import {
	checkConnection,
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
	for (const extension of REQUIRED_EXTENSIONS) {
		// Extension names come from a fixed allowlist, not user input.
		await pool.query(`CREATE EXTENSION IF NOT EXISTS "${extension}"`);
	}
	return [...REQUIRED_EXTENSIONS];
}

async function runBootstrap(options: BootstrapOptions): Promise<BootstrapResult> {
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

/** Returns the Drizzle database handle after ensuring bootstrap has run. */
export async function getDb(): Promise<Database> {
	if (!isDbBootstrapped()) {
		await bootstrapDb();
	}
	return getDrizzleDb();
}
