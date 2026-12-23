import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseJobPayload } from '../jobs/queue.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { findWorkspaceTenantScopeBySlug } from '../repositories/workspace.repo.js';
import { createPage, deletePage, movePagePath, updatePage } from './page.service.js';

const { enqueueJobMock } = vi.hoisted(() => ({
	enqueueJobMock: vi.fn(
		async (_name: string, _payload: unknown, _options?: unknown) => 'job-id'
	)
}));

vi.mock('../jobs/queue.js', () => ({ enqueueJob: enqueueJobMock }));

loadTestEnv();

function reindexCalls(): Array<{
	payload: BaseJobPayload;
	options: Record<string, unknown> | undefined;
}> {
	return enqueueJobMock.mock.calls
		.filter(([name]) => name === 'reader.reindex')
		.map(([, payload, options]) => ({
			payload: payload as BaseJobPayload,
			options: options as Record<string, unknown> | undefined
		}));
}

const basePage = {
	title: 'Enqueue Page',
	description: '',
	icon: '',
	content: '# Enqueue\n\nBody.',
	tags: [] as string[],
	reason: 'enqueue spec'
};

describe.skipIf(!hasTestDatabaseUrl())('reader.reindex enqueue on page publish/update', () => {
	let orgId = '';
	let workspaceId = '';

	beforeAll(async () => {
		await resetTestDatabase();
		const scope = await findWorkspaceTenantScopeBySlug('default');
		if (!scope) throw new Error('default workspace missing');
		orgId = scope.organizationId;
		workspaceId = scope.workspaceId;
	});

	beforeEach(() => {
		enqueueJobMock.mockClear();
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('enqueues a workspace-scoped job when a published page is created', async () => {
		const path = 'enqueue/create-published';
		await createPage({ ...basePage, path, publishState: 'published' });

		const calls = reindexCalls();
		expect(calls).toHaveLength(1);
		expect(calls[0]!.payload).toMatchObject({
			orgId,
			workspaceId,
			pagePaths: [path],
			reason: 'page.created'
		});
		expect(String(calls[0]!.options?.singletonKey)).toContain(workspaceId);
	});

	it('does not enqueue for a draft page', async () => {
		await createPage({ ...basePage, path: 'enqueue/create-draft', publishState: 'draft' });
		expect(reindexCalls()).toHaveLength(0);
	});

	it('enqueues on publish -> unpublish so stale chunks are pruned', async () => {
		const path = 'enqueue/unpublish';
		await createPage({ ...basePage, path, publishState: 'published' });
		enqueueJobMock.mockClear();

		await updatePage({
			...basePage,
			currentPath: path,
			path,
			publishState: 'draft'
		});

		const calls = reindexCalls();
		expect(calls).toHaveLength(1);
		expect(calls[0]!.payload).toMatchObject({
			orgId,
			workspaceId,
			pagePaths: [path]
		});
	});

	it('does not enqueue for draft -> draft updates', async () => {
		const path = 'enqueue/draft-update';
		await createPage({ ...basePage, path, publishState: 'draft' });
		enqueueJobMock.mockClear();

		await updatePage({
			...basePage,
			currentPath: path,
			path,
			content: '# Enqueue\n\nUpdated draft body.',
			publishState: 'draft'
		});
		expect(reindexCalls()).toHaveLength(0);
	});

	it('enqueues both old and new paths when a published page moves', async () => {
		const from = 'enqueue/move-from';
		const to = 'enqueue/move-to';
		await createPage({ ...basePage, path: from, publishState: 'published' });
		enqueueJobMock.mockClear();

		await movePagePath(from, to);

		const paths = reindexCalls().flatMap((call) => (call.payload.pagePaths as string[]) ?? []);
		expect(paths).toEqual(expect.arrayContaining([from, to]));
	});

	it('enqueues on delete of a published page', async () => {
		const path = 'enqueue/delete';
		await createPage({ ...basePage, path, publishState: 'published' });
		enqueueJobMock.mockClear();

		await deletePage(path);

		const calls = reindexCalls();
		expect(calls).toHaveLength(1);
		expect(calls[0]!.payload).toMatchObject({
			orgId,
			workspaceId,
			pagePaths: [path],
			reason: 'page.deleted'
		});
	});
});
