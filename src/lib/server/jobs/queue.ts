import { PgBoss } from 'pg-boss';
import { getServerConfig } from '../config/env.js';
import { isValidUuid } from '../db/record-id.js';
import { runWithoutTransactionContext, withTx } from '../db/client.js';
import { runWithTenantContext } from '../db/tenant-context.js';
import type { ReaderReindexJobPayload } from '../services/reader-index.service.js';

export interface BaseJobPayload {
	/** Mandatory organization/tenant UUID for every job. */
	orgId: string;
	/** Optional workspace UUID when the job is workspace-scoped. */
	workspaceId?: string;
	[key: string]: unknown;
}

export type JobHandler = (
	payload: BaseJobPayload,
	context: { jobId: string; name: string; attempt: number; orgId: string; workspaceId?: string }
) => Promise<unknown>;

export interface QueueConfigOptions {
	retryLimit?: number;
	retryDelay?: number;
	retryDelayMax?: number;
	retryBackoff?: boolean;
	expireInSeconds?: number;
	deleteAfterSeconds?: number;
	/** Per-node worker concurrency (optional). */
	localConcurrency?: number;
}

interface RegisteredJob {
	handler: JobHandler;
	queueOptions: QueueConfigOptions;
}

export interface StartJobQueueOptions {
	worker?: boolean;
	connectionString?: string;
	schema?: string;
	/** When true, this process only runs workers (no web concerns). */
	workerOnly?: boolean;
}

interface JobQueueState {
	boss: PgBoss | null;
	started: boolean;
	starting: Promise<PgBoss> | null;
	workerEnabled: boolean;
	handlers: Map<string, RegisteredJob>;
	queueNames: Set<string>;
	shutdownInstalled: boolean;
}

const GLOBAL_JOBS_KEY = '__lolobaseJobQueueState' as const;
export const PGBOSS_SCHEMA = 'pgboss';
const QUEUE_NAME_RE = /^[a-z][a-z0-9_.-]{1,63}$/;

export const DEFAULT_JOB_QUEUE_OPTIONS: QueueConfigOptions = {
	retryLimit: 2,
	retryDelay: 1,
	retryDelayMax: 60,
	retryBackoff: true,
	expireInSeconds: 300,
	deleteAfterSeconds: 604800
};

function getJobState(): JobQueueState {
	const store = globalThis as Record<string, unknown>;
	if (!store[GLOBAL_JOBS_KEY]) {
		const state: JobQueueState = {
			boss: null,
			started: false,
			starting: null,
			workerEnabled: true,
			handlers: new Map(),
			queueNames: new Set(),
			shutdownInstalled: false
		};
		seedBuiltinQueues(state);
		store[GLOBAL_JOBS_KEY] = state;
	}
	return store[GLOBAL_JOBS_KEY] as JobQueueState;
}

function seedBuiltinQueues(state: JobQueueState): void {
	const builtins: Array<[string, QueueConfigOptions]> = [
		// Exponential retry up to 10 minutes so a transient object-store outage
		// (MinIO/S3 restart, network blip) is retried long enough to recover
		// instead of exhausting retries while the store is still down.
		['asset.delete', { retryLimit: 10, retryDelay: 2, retryDelayMax: 60, retryBackoff: true }],
		['asset.reconcile', { retryLimit: 2, retryDelay: 5, retryDelayMax: 300, retryBackoff: true }],
		['reader.reindex', { retryLimit: 2, retryDelay: 2, retryDelayMax: 60, retryBackoff: true }]
	];
	for (const [name, queueOptions] of builtins) {
		state.queueNames.add(name);
		if (state.handlers.has(name)) continue;
		const handler: JobHandler =
			name === 'asset.delete'
				? async (payload) => {
						const mod = await import('../services/asset.service.js');
						await mod.processAssetDeleteJob(payload as {
							orgId: string;
							workspaceId?: string;
							assetId: string;
							objectKey?: string;
							driver?: 'local' | 's3';
						});
					}
				: name === 'asset.reconcile'
					? async (payload) => {
							const mod = await import('../services/asset.service.js');
							await mod.reconcileAssets({
								orgId: payload.orgId,
								dryRun: Boolean(payload.dryRun)
							});
						}
					: name === 'reader.reindex'
						? async (payload) => {
								const mod = await import('../services/reader-index.service.js');
								// The worker validates that workspaceId is present (mandatory for reindex).
								await mod.processReaderReindexJob(
									payload as unknown as ReaderReindexJobPayload
								);
							}
						: async () => undefined;
		state.handlers.set(name, { handler, queueOptions });
	}
}

function buildQueueSettings(options: QueueConfigOptions = {}): Record<string, unknown> {
	const retryBackoff = options.retryBackoff ?? true;
	return {
		retryLimit: options.retryLimit ?? 2,
		retryDelay: options.retryDelay ?? 1,
		retryBackoff,
		...(retryBackoff && options.retryDelayMax !== undefined
			? { retryDelayMax: options.retryDelayMax }
			: {}),
		expireInSeconds: options.expireInSeconds ?? 300,
		deleteAfterSeconds: options.deleteAfterSeconds ?? 604800
	};
}

function structuredLog(
	event: string,
	fields: Record<string, unknown>,
	level: 'info' | 'error' = 'info'
): void {
	const line = JSON.stringify({ component: 'jobs', event, ...fields });
	if (level === 'error') console.error(line);
	else console.info(line);
}

export function validateJobQueueName(name: string): void {
	if (typeof name !== 'string' || !QUEUE_NAME_RE.test(name)) {
		throw new Error(`Invalid job queue name: ${String(name)}`);
	}
}

export function assertValidJobPayload(
	name: string,
	payload: unknown
): asserts payload is BaseJobPayload {
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
		throw new Error(`Job "${name}" requires a payload object with orgId`);
	}
	const candidate = payload as Record<string, unknown>;
	if (typeof candidate.orgId !== 'string' || !isValidUuid(candidate.orgId)) {
		throw new Error(`Job "${name}" payload requires a valid UUID orgId`);
	}
	if (
		candidate.workspaceId !== undefined &&
		(typeof candidate.workspaceId !== 'string' || !isValidUuid(candidate.workspaceId))
	) {
		throw new Error(`Job "${name}" payload workspaceId must be a UUID when provided`);
	}
}

/**
 * Register or replace a typed job handler. Built-in queues in Phase 0:
 * asset.delete, asset.reconcile, reader.reindex.
 */
export function registerJobHandler(
	name: string,
	handler: JobHandler,
	queueOptions: QueueConfigOptions = {}
): void {
	validateJobQueueName(name);
	if (typeof handler !== 'function') throw new Error('Job handler must be a function');
	const state = getJobState();
	const existing = state.handlers.get(name);
	state.handlers.set(name, {
		handler,
		queueOptions: { ...DEFAULT_JOB_QUEUE_OPTIONS, ...(existing?.queueOptions ?? {}), ...queueOptions }
	});
	state.queueNames.add(name);
	if (state.boss && state.started) {
		void attachHandlerToBoss(state, name).catch((error) => {
			structuredLog(
				'job.attach_failed',
				{ jobName: name, error: error instanceof Error ? error.message : String(error) },
				'error'
			);
		});
	}
}

function resolveBossConnectionString(options: StartJobQueueOptions): string {
	return (
		options.connectionString?.trim() ||
		process.env.PG_BOSS_DATABASE_URL?.trim() ||
		getServerConfig().databaseUrl
	);
}

async function attachHandlerToBoss(state: JobQueueState, name: string): Promise<void> {
	const boss = state.boss;
	if (!boss) return;
	const registered = state.handlers.get(name);
	if (!registered) return;
	const queueOptions = registered.queueOptions;
	const queueConfig = buildQueueSettings(queueOptions);
	const existing = await boss.getQueue(name);
	if (!existing) {
		await boss.createQueue(name, queueConfig);
	} else {
		// Keep retry/expiration policy in sync with code on existing installs.
		await boss.updateQueue(name, queueConfig as Parameters<PgBoss['updateQueue']>[1]);
	}
	if (!state.workerEnabled) return;
	await boss.work(
		name,
		{
			localConcurrency: Math.max(1, Math.min(10, queueOptions.localConcurrency ?? 1)),
			pollingIntervalSeconds: 1
		},
		async (jobs) => {
			for (const job of jobs) {
				const payload = job.data as BaseJobPayload;
				assertValidJobPayload(name, payload);
				structuredLog('job.started', {
					jobName: name,
					jobId: job.id,
					orgId: payload.orgId,
					workspaceId: payload.workspaceId ?? null,
					attempt: job.retryCount
				});
				const startedAt = Date.now();
				try {
					const tenantContext = {
						orgId: payload.orgId,
						source: 'default' as const,
						...(payload.workspaceId ? { workspaceId: payload.workspaceId } : {})
					};
					const { bootstrapDb } = await import('../db/bootstrap.js');
					await bootstrapDb();
					await runWithTenantContext(tenantContext, () =>
						withTx((tx) =>
							registered.handler(payload, {
								jobId: job.id,
								name,
								attempt: job.retryCount,
								orgId: payload.orgId,
								...(payload.workspaceId ? { workspaceId: payload.workspaceId } : {})
							})
						)
					);
					structuredLog('job.completed', {
						jobName: name,
						jobId: job.id,
						orgId: payload.orgId,
						workspaceId: payload.workspaceId ?? null,
						attempt: job.retryCount,
						durationMs: Date.now() - startedAt
					});
				} catch (error) {
					structuredLog(
						'job.failed',
						{
							jobName: name,
							jobId: job.id,
							orgId: payload.orgId,
							workspaceId: payload.workspaceId ?? null,
							attempt: job.retryCount,
							durationMs: Date.now() - startedAt,
							error: error instanceof Error ? error.message : String(error)
						},
						'error'
					);
					throw error;
				}
			}
		}
	);
}

/**
 * Starts the PostgreSQL-backed pg-boss queue. Safe to call repeatedly; one
 * in-process instance is shared. Workers are enabled unless `worker: false`
 * or JOBS_WORKER_ENABLED=false.
 */
export async function startJobQueue(options: StartJobQueueOptions = {}): Promise<PgBoss> {
	const state = getJobState();
	if (state.started && state.boss) return state.boss;
	if (state.starting) return state.starting;

	state.workerEnabled =
		options.worker ?? (process.env.JOBS_WORKER_ENABLED?.trim().toLowerCase() !== 'false');
	const connectionString = resolveBossConnectionString(options);
	const schema = options.schema?.trim() || process.env.PG_BOSS_SCHEMA?.trim() || PGBOSS_SCHEMA;

	// The worker's polling loop is long-lived: start it in a clean async
	// context so it cannot inherit a caller's withTx() transaction (the first
	// enqueue often happens inside a request transaction) and later run job
	// handlers as savepoints on that already-committed connection.
	state.starting = runWithoutTransactionContext(() => (async () => {
		const boss = new PgBoss({
			connectionString,
			schema,
			max: 2,
			application_name: options.workerOnly ? 'lolobase-jobs-worker' : 'lolobase-jobs',
			migrate: true,
			supervise: state.workerEnabled,
			schedule: state.workerEnabled
		});
		boss.on('error', (error) => {
			structuredLog(
				'queue.error',
				{ error: error instanceof Error ? error.message : String(error) },
				'error'
			);
		});
		await boss.start();
		state.boss = boss;
		for (const name of state.queueNames) {
			await attachHandlerToBoss(state, name);
		}
		if (state.workerEnabled) {
			try {
				const { bootstrapDb } = await import('../db/bootstrap.js');
				await bootstrapDb();
				const { getPool } = await import('../db/client.js');
				const orgRows = await getPool().query<{ id: string }>(
					`SELECT id::text AS id FROM organizations ORDER BY created_at, id`
				);
				for (const row of orgRows.rows) {
					if (!isValidUuid(row.id)) continue;
					await boss.schedule(
						'asset.reconcile',
						'0 3 * * *',
						{ orgId: row.id },
						{ singletonKey: `daily-asset-reconcile-${row.id}` }
					);
				}
			} catch (error) {
				structuredLog(
					'queue.schedule_failed',
					{ jobName: 'asset.reconcile', error: error instanceof Error ? error.message : String(error) },
					'error'
				);
			}
		}
		state.started = true;
		structuredLog('queue.started', { schema, workerEnabled: state.workerEnabled });
		return boss;
	})());

	try {
		return await state.starting;
	} catch (error) {
		state.starting = null;
		state.started = false;
		state.boss = null;
		throw error;
	} finally {
		if (state.started) state.starting = null;
	}
}

/**
 * Enqueues a tenant-scoped job. Requires a valid UUID `orgId` (and valid
 * `workspaceId` when provided). Starts the queue lazily when needed.
 */
export async function enqueueJob(
	name: string,
	payload: BaseJobPayload,
	options: Record<string, unknown> = {}
): Promise<string> {
	validateJobQueueName(name);
	assertValidJobPayload(name, payload);
	const state = getJobState();
	const boss = await startJobQueue();
	const registered = state.handlers.get(name);
	const queueOptions = registered?.queueOptions ?? DEFAULT_JOB_QUEUE_OPTIONS;
	if (!(await boss.getQueue(name))) {
		await boss.createQueue(name, buildQueueSettings(queueOptions));
	}
	const mergedQueueConfig: QueueConfigOptions = {
		...queueOptions,
		...(options.retryLimit !== undefined ? { retryLimit: options.retryLimit as number } : {}),
		...(options.retryDelay !== undefined ? { retryDelay: options.retryDelay as number } : {}),
		...(options.retryDelayMax !== undefined
			? { retryDelayMax: options.retryDelayMax as number }
			: {}),
		...(options.retryBackoff !== undefined
			? { retryBackoff: options.retryBackoff as boolean }
			: {})
	};
	const sendOptions = {
		...buildQueueSettings(mergedQueueConfig),
		...options
	};
	if (sendOptions.retryBackoff === false) delete sendOptions.retryDelayMax;
	const jobId = await boss.send(name, payload, sendOptions as Parameters<PgBoss['send']>[2]);
	if (!jobId) throw new Error(`Failed to enqueue job "${name}"`);
	return jobId;
}

export interface JobQueueStatus {
	started: boolean;
	workerEnabled: boolean;
	queues: string[];
}

export function getJobQueueStatus(): JobQueueStatus {
	const state = getJobState();
	return {
		started: state.started,
		workerEnabled: state.workerEnabled,
		queues: [...state.queueNames]
	};
}

/** Gracefully stops workers and closes pg-boss connections. */
export async function stopJobQueue(options: { graceful?: boolean; timeout?: number } = {}): Promise<void> {
	const state = getJobState();
	const boss = state.boss;
	state.boss = null;
	state.started = false;
	state.starting = null;
	if (!boss) return;
	try {
		await boss.stop({
			graceful: options.graceful ?? true,
			timeout: options.timeout ?? 5000
		});
	} catch (error) {
		structuredLog(
			'queue.stop_failed',
			{ error: error instanceof Error ? error.message : String(error) },
			'error'
		);
	}
}

/** Test helper: reset handler registrations/cache (call after stopJobQueue). */
export function resetJobQueueStateForTests(): void {
	const store = globalThis as Record<string, unknown>;
	delete store[GLOBAL_JOBS_KEY];
}
