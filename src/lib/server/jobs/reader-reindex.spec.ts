import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPool } from '../db/client.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { runWithTenantContext } from '../db/tenant-context.js';
import { insertPage } from '../repositories/page.repo.js';
import { findWorkspaceTenantScopeBySlug } from '../repositories/workspace.repo.js';
import { importWorkspaceDocsManifest } from '../services/docs-manifest.service.js';
import { processReaderReindexJob } from '../services/reader-index.service.js';
import {
	enqueueJob,
	resetJobQueueStateForTests,
	startJobQueue,
	stopJobQueue
} from './queue.js';

loadTestEnv();

const DIMENSIONS = 1536;
const PAGE_PATH = 'reindex/guide';
const GUIDE_CONTENT = [
	'# Guide',
	'',
	'Intro to reindexing.',
	'',
	'## 安裝',
	'',
	'安裝指南 install instructions for the reader.'
].join('\n');

const EMBEDDING_ENV_KEYS = [
	'EMBEDDING_API_URL',
	'EMBEDDING_API_KEY',
	'EMBEDDING_MODEL',
	'EMBEDDING_DIMENSIONS'
] as const;
const savedEnv: Record<string, string | undefined> = {};

function configureEmbeddingEnv(): void {
	process.env.EMBEDDING_API_URL = 'http://127.0.0.1:11434/v1/embeddings';
	process.env.EMBEDDING_API_KEY = '';
	process.env.EMBEDDING_MODEL = 'test-embed';
	process.env.EMBEDDING_DIMENSIONS = String(DIMENSIONS);
}

function clearEmbeddingEnv(): void {
	for (const key of EMBEDDING_ENV_KEYS) delete process.env[key];
}

function createEmbeddingFetch() {
	const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url =
			typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
		if (!url.includes('/embeddings')) {
			return new Response('unexpected provider URL', { status: 500 });
		}
		const body = init?.body ? (JSON.parse(String(init.body)) as { input?: unknown }) : {};
		const inputs = Array.isArray(body.input) ? body.input : [body.input];
		const data = inputs.map((_, index) => ({
			index,
			embedding: new Array<number>(DIMENSIONS).fill(0).map((__, i) => (i === 0 ? 1 : 0))
		}));
		return new Response(JSON.stringify({ data }), {
			status: 200,
			headers: { 'content-type': 'application/json' }
		});
	}) as unknown as typeof fetch;
	return fetchImpl;
}

async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 15000): Promise<void> {
	const started = Date.now();
	while (!(await predicate())) {
		if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for condition');
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
}

async function countChunksForPage(pageId: string): Promise<number> {
	const result = await getPool().query<{ count: number }>(
		'SELECT count(*)::int AS count FROM doc_chunks WHERE page_id = $1',
		[pageId]
	);
	return Number(result.rows[0]?.count ?? 0);
}

describe.skipIf(!hasTestDatabaseUrl())('Phase 1 E3 reader.reindex job', () => {
	let orgId = '';
	let workspaceId = '';
	let pageId = '';

	beforeAll(() => {
		for (const key of EMBEDDING_ENV_KEYS) savedEnv[key] = process.env[key];
	});

	beforeEach(async () => {
		await stopJobQueue({ graceful: false });
		resetJobQueueStateForTests();
		await resetTestDatabase();
		const scope = await findWorkspaceTenantScopeBySlug('default');
		if (!scope) throw new Error('default workspace missing');
		orgId = scope.organizationId;
		workspaceId = scope.workspaceId;
		const page = await insertPage({
			workspaceId: 'default',
			path: PAGE_PATH,
			title: 'Reindex Guide',
			description: '',
			icon: '',
			content: GUIDE_CONTENT,
			tags: [],
			publishState: 'published',
			visibility: 'public',
			outboundTargets: [],
			now: new Date().toISOString(),
			reason: 'reindex seed'
		});
		pageId = page.id;
		await importWorkspaceDocsManifest('default', { name: 'Reindex Docs' });
	});

	afterEach(async () => {
		vi.unstubAllGlobals();
		await stopJobQueue({ graceful: false });
		resetJobQueueStateForTests();
		clearEmbeddingEnv();
	});

	afterAll(async () => {
		for (const key of EMBEDDING_ENV_KEYS) {
			if (savedEnv[key] === undefined) delete process.env[key];
			else process.env[key] = savedEnv[key];
		}
		await closeTestDatabase();
	});

	it('requires valid orgId, workspaceId and non-empty pagePaths', async () => {
		await expect(
			processReaderReindexJob({ orgId } as never)
		).rejects.toThrow(/workspaceId/i);
		await expect(
			processReaderReindexJob({ orgId: 'not-a-uuid', workspaceId } as never)
		).rejects.toThrow(/orgId/i);
		await expect(
			processReaderReindexJob({ orgId, workspaceId, pagePaths: [] } as never)
		).rejects.toThrow(/pagePaths/i);
	});

	it('rejects a payload whose orgId does not match the active tenant context', async () => {
		await expect(
			runWithTenantContext(
				{ orgId: '00000000-0000-4000-8000-000000000099' },
				() =>
					processReaderReindexJob(
						{ orgId, workspaceId },
						{ fetchImpl: createEmbeddingFetch() }
					)
			)
		).rejects.toThrow(/does not match the active tenant context/i);
	});

	it('skips cleanly when the embedding provider is not configured', async () => {
		clearEmbeddingEnv();
		const result = await processReaderReindexJob({ orgId, workspaceId });
		expect(result).toMatchObject({
			status: 'skipped',
			reason: 'embedding_provider_unconfigured',
			workspaceSlug: 'default'
		});
		expect(await countChunksForPage(pageId)).toBe(0);
	});

	it('does not see a workspace from another organization (tenant context enforced)', async () => {
		const result = await processReaderReindexJob(
			{ orgId: '00000000-0000-4000-8000-000000000099', workspaceId },
			{ fetchImpl: createEmbeddingFetch() }
		);
		expect(result).toMatchObject({ status: 'skipped', reason: 'workspace_not_found' });
	});

	it('indexes and chunks public pages under tenant context', async () => {
		configureEmbeddingEnv();
		const result = await processReaderReindexJob(
			{ orgId, workspaceId, pagePaths: [PAGE_PATH] },
			{ fetchImpl: createEmbeddingFetch() }
		);
		expect(result).toMatchObject({
			status: 'indexed',
			workspaceSlug: 'default',
			mode: 'incremental',
			pagesIndexed: 1
		});
		if (result.status !== 'indexed') throw new Error('expected indexed result');
		expect(result.chunksInserted).toBeGreaterThan(0);
		expect(await countChunksForPage(pageId)).toBe(result.chunksInserted);

		const chunks = await getPool().query<{
			search_vector: string;
			content_bigrams: string[];
			visibility: string;
		}>(
			`SELECT search_vector::text AS search_vector, content_bigrams, visibility
			 FROM doc_chunks WHERE page_id = $1 ORDER BY chunk_index`,
			[pageId]
		);
		expect(chunks.rows.length).toBeGreaterThan(0);
		expect(chunks.rows.every((row) => row.visibility === 'public')).toBe(true);
		expect(chunks.rows.every((row) => row.search_vector.length > 0)).toBe(true);
		expect(
			chunks.rows.some((row) => row.content_bigrams.includes('安裝'))
		).toBe(true);
	});

	it('runs through the pg-boss reader.reindex worker', async () => {
		configureEmbeddingEnv();
		vi.stubGlobal('fetch', createEmbeddingFetch());
		await startJobQueue({ worker: true });
		await enqueueJob('reader.reindex', {
			orgId,
			workspaceId,
			pagePaths: [PAGE_PATH],
			reason: 'spec'
		});
		await waitFor(async () => (await countChunksForPage(pageId)) > 0);
		expect(await countChunksForPage(pageId)).toBeGreaterThan(0);
	}, 20_000);
});
