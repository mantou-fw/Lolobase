import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetCacheMetricsForTests, resetCacheStoreForTests } from '../cache/cache-store.js';
import { getPool } from '../db/client.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { insertPage } from '../repositories/page.repo.js';
import { resetRouteRateLimitsForTests } from '../security/route-limits.js';
import { importWorkspaceDocsManifest } from './docs-manifest.service.js';
import { searchPublicDocsHybrid } from './public-search.service.js';

/**
 * Phase 1 E3.3 search-quality eval fixture: Traditional Chinese (zh-TW),
 * English and mixed CJK/Latin queries with reordered words, a 1-character
 * typo, and private/draft/manifest-excluded canaries that must never leak.
 *
 * Runs against the isolated test PostgreSQL database (`DATABASE_URL`, name
 * containing "test") and skips cleanly when none is configured.
 */
loadTestEnv();

const DIMENSIONS = 1536;
const MANIFEST = {
	name: 'Search Eval Docs',
	navigation: {
		tabs: [
			{
				tab: 'Guides',
				pages: [
					'guides/authentication',
					'guides/zh-tw-install',
					'guides/mixed-search',
					'guides/reordered'
				]
			}
		]
	},
	exclude: ['secret/excluded']
};

const EMBEDDING_ENV_KEYS = [
	'EMBEDDING_API_URL',
	'EMBEDDING_API_KEY',
	'EMBEDDING_MODEL',
	'EMBEDDING_DIMENSIONS'
] as const;
const savedEnv: Record<string, string | undefined> = {};

function embeddingVector(primary: number, secondary = 0): number[] {
	const vector = new Array<number>(DIMENSIONS).fill(0);
	vector[0] = primary;
	vector[1] = secondary;
	return vector;
}

function createEmbeddingFetch(vector: number[] = embeddingVector(1)) {
	return (async (input: RequestInfo | URL) => {
		const url =
			typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
		if (!url.includes('/embeddings')) return new Response('unexpected url', { status: 500 });
		return new Response(JSON.stringify({ data: [{ index: 0, embedding: vector }] }), {
			status: 200,
			headers: { 'content-type': 'application/json' }
		});
	}) as unknown as typeof fetch;
}

function configureEmbeddingEnv(): void {
	process.env.EMBEDDING_API_URL = 'http://127.0.0.1:11434/v1/embeddings';
	process.env.EMBEDDING_API_KEY = '';
	process.env.EMBEDDING_MODEL = 'test-embed';
	process.env.EMBEDDING_DIMENSIONS = String(DIMENSIONS);
}

const basePage = {
	workspaceId: 'default',
	description: '',
	icon: '',
	tags: [] as string[],
	publishState: 'published' as const,
	outboundTargets: [] as string[],
	visibility: 'public' as const,
	now: new Date().toISOString()
};

interface EvalFixture {
	pages: Record<string, { id: string; path: string }>;
}

async function insertChunk(input: {
	pageId: string;
	pagePath: string;
	anchor: string;
	heading: string;
	content: string;
	embedding?: number[] | null;
}): Promise<void> {
	const scope = await getPool().query<{ id: string }>(
		`SELECT id FROM workspaces WHERE slug = 'default' LIMIT 1`
	);
	const workspaceId = scope.rows[0]?.id;
	if (!workspaceId) throw new Error('default workspace missing');
	await getPool().query(
		`INSERT INTO doc_chunks
			(workspace_id, page_id, page_path, chunk_index, heading, anchor, content, content_hash, token_count, embedding, visibility, metadata)
		 VALUES ($1,$2,$3,0,$4,$5,$6,$7,8,$8::vector,'public','{}'::jsonb)`,
		[
			workspaceId,
			input.pageId,
			input.pagePath,
			input.heading,
			input.anchor,
			input.content,
			`hash-${input.pagePath}`,
			input.embedding ? `[${input.embedding.join(',')}]` : null
		]
	);
}

async function seedEvalFixture(): Promise<EvalFixture> {
	await importWorkspaceDocsManifest('default', MANIFEST);
	const definitions = [
		{
			path: 'guides/authentication',
			title: 'Authentication Middleware',
			content: '# Authentication\n\nAuthentication middleware validates browser sessions before requests.'
		},
		{
			path: 'guides/zh-tw-install',
			title: '繁體中文安裝指南',
			content: '# 安裝\n\n本指南說明如何在 macOS 與 Linux 上完成安裝與設定。'
		},
		{
			path: 'guides/mixed-search',
			title: '混合搜尋 Hybrid Search',
			content: '# 混合搜尋\n\n支援繁體中文與 English 的混合搜尋，包含 install 與設定步驟。'
		},
		{
			path: 'guides/reordered',
			title: 'Middleware Authentication Notes',
			content: '# Notes\n\nMiddleware authentication ordering matters for request pipelines.'
		},
		{
			path: 'private/secret',
			title: 'Private Canary',
			content: '# Private\n\n安裝 canary authentication secret.',
			visibility: 'private' as const
		},
		{
			path: 'draft/wip',
			title: 'Draft Canary',
			content: '# Draft\n\n安裝 canary authentication draft.',
			publishState: 'draft' as const
		},
		{
			path: 'secret/excluded',
			title: 'Excluded Canary',
			content: '# Excluded\n\n安裝 canary authentication excluded.'
		}
	];
	const pages: Record<string, { id: string; path: string }> = {};
	for (const definition of definitions) {
		const created = await insertPage({
			...basePage,
			path: definition.path,
			title: definition.title,
			content: definition.content,
			...(definition.visibility ? { visibility: definition.visibility } : {}),
			...(definition.publishState ? { publishState: definition.publishState } : {})
		});
		pages[definition.path] = { id: created.id, path: created.path };
	}
	return { pages };
}

async function seedChunks(fixture: EvalFixture, withEmbeddings: boolean): Promise<void> {
	const chunks: Array<{
		path: string;
		anchor: string;
		heading: string;
		content: string;
		embedding?: number[];
	}> = [
		{
			path: 'guides/authentication',
			anchor: 'authentication',
			heading: 'Authentication',
			content: 'Authentication middleware validates browser sessions before requests.',
			embedding: embeddingVector(1, 0)
		},
		{
			path: 'guides/zh-tw-install',
			anchor: '安裝',
			heading: '安裝',
			content: '繁體中文安裝指南：本指南說明如何在 macOS 與 Linux 上完成安裝與設定。',
			embedding: embeddingVector(0.5, 0.5)
		},
		{
			path: 'guides/mixed-search',
			anchor: '混合搜尋',
			heading: '混合搜尋',
			content: '支援繁體中文與 English 的混合搜尋，包含 install 與設定步驟。',
			embedding: embeddingVector(0.7, 0.3)
		},
		{
			path: 'guides/reordered',
			anchor: 'notes',
			heading: 'Notes',
			content: 'Middleware authentication ordering matters for request pipelines.',
			embedding: embeddingVector(0.9, 0.1)
		}
	];
	for (const chunk of chunks) {
		const page = fixture.pages[chunk.path]!;
		await insertChunk({
			pageId: page.id,
			pagePath: page.path,
			anchor: chunk.anchor,
			heading: chunk.heading,
			content: chunk.content,
			embedding: withEmbeddings ? chunk.embedding : null
		});
	}
}

describe.skipIf(!hasTestDatabaseUrl())('Phase 1 E3.3 zh-TW/en/mixed search eval fixture', () => {
	let fixture: EvalFixture;

	beforeAll(() => {
		for (const key of EMBEDDING_ENV_KEYS) savedEnv[key] = process.env[key];
	});

	beforeEach(async () => {
		for (const key of EMBEDDING_ENV_KEYS) delete process.env[key];
		resetRouteRateLimitsForTests();
		resetCacheStoreForTests();
		resetCacheMetricsForTests();
		await resetTestDatabase();
		fixture = await seedEvalFixture();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	afterAll(async () => {
		for (const key of Object.keys(savedEnv)) {
			if (savedEnv[key] === undefined) delete process.env[key];
			else process.env[key] = savedEnv[key];
		}
		await closeTestDatabase();
	});

	async function paths(query: string): Promise<string[]> {
		const outcome = await searchPublicDocsHybrid({
			workspaceSlug: 'default',
			query,
			recordTelemetry: false
		});
		expect(outcome).not.toBeNull();
		return outcome!.results.map((item) => item.path);
	}

	it('matches reordered English words to the same page', async () => {
		await seedChunks(fixture, false);
		const result = await paths('middleware authentication');
		expect(result[0]).toBe('guides/authentication');
		expect(result).toEqual(expect.arrayContaining(['guides/reordered']));
	});

	it('recovers from a 1-character typo', async () => {
		await seedChunks(fixture, false);
		const result = await paths('authentcation');
		expect(result).toContain('guides/authentication');
	});

	it('matches zh-TW queries and mixed CJK/Latin queries', async () => {
		await seedChunks(fixture, false);
		const zh = await paths('繁體中文');
		expect(zh).toEqual(expect.arrayContaining(['guides/zh-tw-install', 'guides/mixed-search']));

		const mixed = await paths('安裝 install');
		expect(mixed).toEqual(expect.arrayContaining(['guides/zh-tw-install', 'guides/mixed-search']));
	});

	it('keeps quality ranking with the 3-way vector path when embeddings exist', async () => {
		await seedChunks(fixture, true);
		configureEmbeddingEnv();
		const outcome = await searchPublicDocsHybrid({
			workspaceSlug: 'default',
			query: 'middleware authentication',
			recordTelemetry: false,
			fetchImpl: createEmbeddingFetch()
		});
		expect(outcome).not.toBeNull();
		expect(outcome!.usedVector).toBe(true);
		expect(outcome!.results.map((item) => item.path)).toContain('guides/authentication');
	});

	it('never leaks private, draft or manifest-excluded canaries', async () => {
		await seedChunks(fixture, false);
		// Give each canary page a *public-visibility chunk* so only the page-level
		// guards (visibility, draft status, manifest exclude) can hide it.
		for (const path of ['private/secret', 'draft/wip', 'secret/excluded']) {
			const page = fixture.pages[path]!;
			await insertChunk({
				pageId: page.id,
				pagePath: page.path,
				anchor: 'canary',
				heading: 'Canary',
				content: 'canary 安裝 authentication secret'
			});
		}
		for (const query of ['canary', '安裝 canary', 'authentication canary']) {
			const result = await paths(query);
			expect(result).not.toContain('private/secret');
			expect(result).not.toContain('draft/wip');
			expect(result).not.toContain('secret/excluded');
		}
	});
});
