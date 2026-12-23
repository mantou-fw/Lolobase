import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTx } from '../db/client.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { runWithTenantContext } from '../db/tenant-context.js';
import { DEFAULT_ORGANIZATION_ID } from '../repositories/organization.repo.js';
import {
	enqueueJob,
	getJobQueueStatus,
	registerJobHandler,
	resetJobQueueStateForTests,
	startJobQueue,
	stopJobQueue
} from './queue.js';

loadTestEnv();

const waitFor = async (predicate: () => boolean, timeoutMs = 12000): Promise<void> => {
	const started = Date.now();
	while (!predicate()) {
		if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for job');
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
};

describe.skipIf(!hasTestDatabaseUrl())('F2 pg-boss job queue', () => {
	beforeAll(async () => {
		await resetTestDatabase();
		await stopJobQueue({ graceful: false });
		resetJobQueueStateForTests();
	});

	afterAll(async () => {
		await stopJobQueue({ graceful: true });
		resetJobQueueStateForTests();
		await closeTestDatabase();
	});

	it('requires a valid orgId (and workspaceId when provided)', async () => {
		await expect(
			enqueueJob('test.invalid', { orgId: 'not-a-uuid' } as never)
		).rejects.toThrow(/orgId/i);
		await expect(
			enqueueJob('test.invalid', {} as never)
		).rejects.toThrow(/orgId/i);
		await expect(
			enqueueJob('test.invalid', {
				orgId: DEFAULT_ORGANIZATION_ID,
				workspaceId: 'bad-workspace'
			})
		).rejects.toThrow(/workspaceId/i);
	});

	it('persists jobs and retries a transient failure until success', async () => {
		let attempts = 0;
		let succeeded = false;
		let seenOrgId = '';
		registerJobHandler(
			'test.retry',
			async (payload, context) => {
				attempts += 1;
				seenOrgId = payload.orgId;
				expect(context.orgId).toBe(DEFAULT_ORGANIZATION_ID);
				if (attempts === 1) throw new Error('transient failure');
				succeeded = true;
			},
			{ retryLimit: 2, retryDelay: 1, retryBackoff: false }
		);
		await startJobQueue();
		const jobId = await enqueueJob(
			'test.retry',
			{ orgId: DEFAULT_ORGANIZATION_ID },
			{ singletonKey: `retry-${Date.now()}` }
		);
		expect(jobId).toBeTruthy();
		expect(getJobQueueStatus().started).toBe(true);
		expect(getJobQueueStatus().queues).toContain('test.retry');
		await waitFor(() => succeeded);
		expect(attempts).toBe(2);
		expect(seenOrgId).toBe(DEFAULT_ORGANIZATION_ID);

		await stopJobQueue({ graceful: true });
		expect(getJobQueueStatus().started).toBe(false);
	});

	it('persists jobs for a worker-disabled producer and survives enqueue before worker start', async () => {
		await stopJobQueue({ graceful: true });
		resetJobQueueStateForTests();
		let processed = false;
		registerJobHandler(
			'test.producer',
			async (payload) => {
				expect(payload.orgId).toBe(DEFAULT_ORGANIZATION_ID);
				processed = true;
			},
			{ retryLimit: 1, retryDelay: 1 }
		);
		const producerBoss = await startJobQueue({ worker: false });
		await enqueueJob('test.producer', { orgId: DEFAULT_ORGANIZATION_ID });
		const stored = await producerBoss.findJobs<{ orgId: string }>('test.producer', { limit: 10 });
		expect(stored.some((job) => job.data.orgId === DEFAULT_ORGANIZATION_ID)).toBe(true);
		await stopJobQueue({ graceful: true });

		resetJobQueueStateForTests();
		registerJobHandler(
			'test.producer',
			async (payload) => {
				expect(payload.orgId).toBe(DEFAULT_ORGANIZATION_ID);
				processed = true;
			},
			{ retryLimit: 1, retryDelay: 1 }
		);
		await startJobQueue({ worker: true });
		await waitFor(() => processed);
	});

	it('starts the worker outside the caller transaction so jobs never inherit it', async () => {
		await stopJobQueue({ graceful: true });
		resetJobQueueStateForTests();
		let releaseJob!: () => void;
		const gate = new Promise<void>((resolve) => {
			releaseJob = resolve;
		});
		let processed = false;
		registerJobHandler('test.clean-context', async () => {
			// Hold the job until the enqueuing transaction has committed, then
			// open a nested transaction: with a leaked ALS context this savepoint
			// runs on the committed connection and fails.
			await gate;
			await withTx(async () => {
				processed = true;
			});
		});
		await runWithTenantContext({ orgId: DEFAULT_ORGANIZATION_ID }, () =>
			withTx(async () => {
				// First queue start happens inside the transaction, as when the
				// first enqueue comes from an HTTP request handler.
				await startJobQueue({ worker: true });
				await enqueueJob('test.clean-context', { orgId: DEFAULT_ORGANIZATION_ID });
			})
		);
		releaseJob();
		await waitFor(() => processed);
		expect(processed).toBe(true);
		await stopJobQueue({ graceful: true });
	});

	it('gives asset.delete an exponential retry window that outlasts an object-store outage', async () => {
		await stopJobQueue({ graceful: true });
		resetJobQueueStateForTests();
		const boss = await startJobQueue({ worker: false });
		const queue = await boss.getQueue('asset.delete');
		expect(queue).toMatchObject({
			retryLimit: 10,
			retryDelay: 2,
			retryDelayMax: 60,
			retryBackoff: true
		});
		await stopJobQueue({ graceful: true });
	});
});
