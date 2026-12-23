import { bootstrapDb, createMigrationPool, resetBootstrapState } from './bootstrap.js';
import { closePool } from './client.js';

let envLoadAttempted = false;

/** Load local gitignored `.env` once for tests when DATABASE_URL is not already supplied. */
export function loadTestEnv(): void {
	if (envLoadAttempted) return;
	envLoadAttempted = true;
	if (process.env.DATABASE_URL?.trim()) return;
	try {
		process.loadEnvFile('.env');
	} catch {
		// No local .env: allow callers/tests to supply DATABASE_URL via their environment.
	}
}

export function hasTestDatabaseUrl(): boolean {
	loadTestEnv();
	return Boolean(process.env.DATABASE_URL?.trim());
}

function assertTestDatabase(url: string): void {
	let databaseName = '';
	try {
		databaseName = decodeURIComponent(new URL(url).pathname.replace(/^\/+/, ''));
	} catch {
		// Fall through to the explicit safety error below.
	}
	if (!databaseName || !/test/i.test(databaseName)) {
		throw new Error(
			`Refusing to reset non-test PostgreSQL database "${databaseName || '(unknown)'}"; ` +
				`resetTestDatabase() only runs against a DATABASE_URL whose database name contains "test".`
		);
	}
}

/**
 * Resets the shared PostgreSQL test database to the seeded baseline:
 * ensure schema/migrations exist, truncate every public table, then re-seed.
 * Tests touching PostgreSQL must run serially (fileParallelism: false).
 */
export async function resetTestDatabase(): Promise<void> {
	loadTestEnv();
	const databaseUrl = process.env.DATABASE_URL?.trim();
	if (!databaseUrl) {
		throw new Error(
			'DATABASE_URL is required for PostgreSQL tests. Set it in the environment or create a local .env.'
		);
	}
	assertTestDatabase(databaseUrl);

	resetBootstrapState();
	await bootstrapDb();

	const truncatePool = createMigrationPool();
	try {
		const tables = await truncatePool.query<{ tablename: string }>(
			`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`
		);
		if (tables.rows.length > 0) {
			const quoted = tables.rows
				.map((row) => `"public"."${row.tablename.replaceAll('"', '""')}"`)
				.join(', ');
			await truncatePool.query(`TRUNCATE TABLE ${quoted} RESTART IDENTITY CASCADE`);
		}
	} finally {
		await truncatePool.end().catch(() => undefined);
	}

	resetBootstrapState();
	await bootstrapDb();
}

export async function closeTestDatabase(): Promise<void> {
	try {
		const jobs = await import('../jobs/queue.js');
		await jobs.stopJobQueue({ graceful: true, timeout: 3000 });
		await jobs.stopJobQueue({ graceful: false });
		jobs.resetJobQueueStateForTests();
	} catch {
		// Job queue was not started in this test file.
	}
	await closePool();
	resetBootstrapState();
}
