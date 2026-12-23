import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCacheMetrics, resetCacheMetricsForTests, resetCacheStoreForTests } from '../cache/cache-store.js';
import { getPool } from '../db/client.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { insertPage } from '../repositories/page.repo.js';
import { signupNativeUser } from '../repositories/user.repo.js';
import { resetRouteRateLimitsForTests, hashClientAddress } from '../security/route-limits.js';
import { importWorkspaceDocsManifest } from './docs-manifest.service.js';
import {
	applySearchTabFilter,
	applySearchVersionFilter,
	recordPublicSearchClick,
	resolveSearchActorKind,
	searchPublicDocsHybrid
} from './public-search.service.js';
import { clampPublicSearchLimit, resolvePublicSearchLimits } from '../config/public-search-config.js';
import { normalizeStoredDocsManifest } from '../../domain/docs/docs-manifest.js';
import { GET as searchGet } from '../../../routes/w/[workspace]/_api/search/+server.js';
import { POST as clickPost } from '../../../routes/w/[workspace]/_api/search/click/+server.js';

loadTestEnv();

const DIMENSIONS = 1536;
const MANIFEST = {
	name: 'Search Docs',
	navigation: {
		tabs: [
			{ tab: 'Guides', pages: ['guides/install', 'guides/cjk', 'guides/typo', 'guides/boost-a', 'guides/boost-b'] },
			{ tab: 'API', pages: ['api/reference'] }
		]
	},
	versions: [
		{ id: 'v1', label: 'v1', pathPrefix: 'v1' },
		{ id: 'v2', label: 'v2', default: true }
	],
	exclude: ['secret/excluded']
};

const EMBEDDING_ENV_KEYS = [
	'EMBEDDING_API_URL',
	'EMBEDDING_API_KEY',
	'EMBEDDING_MODEL',
	'EMBEDDING_DIMENSIONS'
] as const;
const SEARCH_ENV_KEYS = [
	'SEARCH_RATE_LIMIT_ANON_PER_MIN',
	'SEARCH_RATE_LIMIT_USER_PER_MIN',
	'SEARCH_MAX_QUERY_CHARS',
	'SEARCH_DEFAULT_LIMIT',
	'SEARCH_MAX_LIMIT',
	'SEARCH_CACHE_TTL_MS'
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

function embeddingVector(primary: number, secondary = 0): number[] {
	const vector = new Array<number>(DIMENSIONS).fill(0);
	vector[0] = primary;
	vector[1] = secondary;
	return vector;
}

function createEmbeddingFetch(vector: number[] = embeddingVector(1)) {
	return (async (input: RequestInfo | URL, _init?: RequestInit) => {
		const url =
			typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
		if (!url.includes('/embeddings')) return new Response('unexpected url', { status: 500 });
		return new Response(
			JSON.stringify({ data: [{ index: 0, embedding: vector }] }),
			{ status: 200, headers: { 'content-type': 'application/json' } }
		);
	}) as unknown as typeof fetch;
}

async function insertChunk(input: {
	pageId: string;
	pagePath: string;
	chunkIndex?: number;
	heading: string;
	anchor: string;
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
		 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::vector,'public','{}'::jsonb)`,
		[
			workspaceId,
			input.pageId,
			input.pagePath,
			input.chunkIndex ?? 0,
			input.heading,
			input.anchor,
			input.content,
			`hash-${input.pagePath}-${input.chunkIndex ?? 0}`,
			8,
			input.embedding ? `[${input.embedding.join(',')}]` : null
		]
	);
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

interface SeededPages {
	pages: Record<string, { id: string; path: string }>;
}

async function seedWorkspace(): Promise<SeededPages> {
	await importWorkspaceDocsManifest('default', MANIFEST);
	const definitions: Array<{
		path: string;
		title: string;
		content: string;
		visibility?: 'public' | 'private' | 'workspace';
		publishState?: 'published' | 'draft';
		frontmatter?: Record<string, unknown>;
	}> = [
		{
			path: 'guides/install',
			title: 'Install Guide',
			content: '# Install\n\ninstallation instructions for macOS and Linux.'
		},
		{
			path: 'guides/cjk',
			title: '安裝指南',
			content: '# 安裝\n\n繁體中文搜尋 install guide 教學。'
		},
		{
			path: 'guides/typo',
			title: 'Authentication Middleware',
			content: '# Auth\n\nauthentication middleware validates browser sessions.'
		},
		{
			path: 'guides/boost-a',
			title: 'Boost A',
			content: '# Boost\n\nidentical boost content.'
		},
		{
			path: 'guides/boost-b',
			title: 'Boost B',
			content: '# Boost\n\nidentical boost content.',
			frontmatter: { boost: 5 }
		},
		{
			path: 'api/reference',
			title: 'API Reference',
			content: '# API\n\nThe widgets endpoint lists all widgets.'
		},
		{
			path: 'v1/legacy',
			title: 'Legacy Guide',
			content: '# Legacy\n\nlegacy installation notes.'
		},
		{
			path: 'private/secret',
			title: 'Private Canary',
			content: '# Private\n\ncanary installation secret.',
			visibility: 'private'
		},
		{
			path: 'draft/wip',
			title: 'Draft Canary',
			content: '# Draft\n\ncanary installation draft.',
			publishState: 'draft'
		},
		{
			path: 'secret/excluded',
			title: 'Excluded Canary',
			content: '# Excluded\n\ncanary installation excluded.'
		}
	];
	const pages: Record<string, { id: string; path: string }> = {};
	for (const definition of definitions) {
		const created = await insertPage({
			...basePage,
			path: definition.path,
			title: definition.title,
			content: definition.content,
			visibility: definition.visibility ?? 'public',
			publishState: definition.publishState ?? 'published',
			...(definition.frontmatter ? { frontmatter: definition.frontmatter } : {})
		});
		pages[definition.path] = { id: created.id, path: created.path };
	}
	return { pages };
}

type AnyHandler = (event: Record<string, unknown>) => Promise<Response>;

interface RouteOptions {
	workspace?: string;
	q?: string;
	version?: string;
	tab?: string;
	lang?: string;
	limit?: string;
	user?: { id: string; email: string; name: string } | null;
	client?: string;
	userAgent?: string;
}

async function invokeSearch(options: RouteOptions = {}): Promise<Response> {
	const workspace = options.workspace ?? 'default';
	const url = new URL(`http://localhost/w/${workspace}/_api/search`);
	if (options.q !== undefined) url.searchParams.set('q', options.q);
	if (options.version !== undefined) url.searchParams.set('version', options.version);
	if (options.tab !== undefined) url.searchParams.set('tab', options.tab);
	if (options.lang !== undefined) url.searchParams.set('lang', options.lang);
	if (options.limit !== undefined) url.searchParams.set('limit', options.limit);
	const headers: Record<string, string> = {};
	if (options.userAgent) headers['user-agent'] = options.userAgent;
	return (searchGet as unknown as AnyHandler)({
		url,
		params: { workspace },
		locals: { user: options.user ?? null, role: null, workspaceSlug: null },
		request: new Request(url, { headers }),
		getClientAddress: () => options.client ?? '127.0.0.1'
	});
}

async function invokeClick(
	body: unknown,
	options: { user?: { id: string; email: string; name: string } | null; client?: string; userAgent?: string } = {}
): Promise<Response> {
	const headers: Record<string, string> = { 'content-type': 'application/json' };
	if (options.userAgent) headers['user-agent'] = options.userAgent;
	return (clickPost as unknown as AnyHandler)({
		request: new Request('http://localhost/w/default/_api/search/click', {
			method: 'POST',
			headers,
			body: JSON.stringify(body)
		}),
		params: { workspace: 'default' },
		locals: { user: options.user ?? null, role: null, workspaceSlug: null },
		getClientAddress: () => options.client ?? '127.0.0.1'
	});
}

async function readResults(response: Response): Promise<Array<{ path: string; anchor: string; score: number }>> {
	const body = (await response.json()) as { results?: Array<{ path: string; anchor: string; score: number }> };
	return body.results ?? [];
}

describe.skipIf(!hasTestDatabaseUrl())('Phase 1 E3 public hybrid search', () => {
	let fixtures: SeededPages;
	let userId = '';

	beforeAll(() => {
		for (const key of [...EMBEDDING_ENV_KEYS, ...SEARCH_ENV_KEYS]) savedEnv[key] = process.env[key];
	});

	beforeEach(async () => {
		for (const key of EMBEDDING_ENV_KEYS) delete process.env[key];
		for (const key of SEARCH_ENV_KEYS) delete process.env[key];
		resetRouteRateLimitsForTests();
		resetCacheStoreForTests();
		resetCacheMetricsForTests();
		await resetTestDatabase();
		fixtures = await seedWorkspace();
		const signup = await signupNativeUser({
			email: 'search-user@example.com',
			name: 'Search User',
			password: 'Search-Pass-123!',
			role: 'viewer',
			avatarColor: '#123456'
		});
		userId = signup.user.id;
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

	it('returns null for an unknown workspace (uniform 404, no existence leak)', async () => {
		expect(
			await searchPublicDocsHybrid({ workspaceSlug: 'does-not-exist', query: 'install' })
		).toBeNull();
	});

	it('uses 3-way RRF with an embedding provider and 2-way lexical fallback without one', async () => {
		const install = fixtures.pages['guides/install']!;
		const cjk = fixtures.pages['guides/cjk']!;
		const vectorOnly = fixtures.pages['guides/typo']!;
		await insertChunk({
			pageId: install.id,
			pagePath: install.path,
			heading: 'Install',
			anchor: 'install',
			content: 'installation instructions for macOS',
			embedding: embeddingVector(1)
		});
		await insertChunk({
			pageId: cjk.id,
			pagePath: cjk.path,
			heading: '安裝',
			anchor: 'install-cjk',
			content: '繁體中文 install guide',
			embedding: embeddingVector(0.6, 0.4)
		});
		await insertChunk({
			pageId: vectorOnly.id,
			pagePath: vectorOnly.path,
			heading: 'Vector Only',
			anchor: 'vector-only',
			content: 'completely unrelated lexical words',
			embedding: embeddingVector(0.99, 0.01)
		});

		const lexicalOnly = await searchPublicDocsHybrid({
			workspaceSlug: 'default',
			query: 'installation',
			recordTelemetry: false
		});
		expect(lexicalOnly).not.toBeNull();
		expect(lexicalOnly!.usedVector).toBe(false);
		const lexicalPaths = lexicalOnly!.results.map((item) => item.path);
		expect(lexicalPaths).toContain('guides/install');
		expect(lexicalPaths).not.toContain('guides/typo');

		configureEmbeddingEnv();
		const threeWay = await searchPublicDocsHybrid({
			workspaceSlug: 'default',
			query: 'installation',
			recordTelemetry: false,
			fetchImpl: createEmbeddingFetch()
		});
		expect(threeWay).not.toBeNull();
		expect(threeWay!.usedVector).toBe(true);
		const threeWayPaths = threeWay!.results.map((item) => item.path);
		expect(threeWayPaths[0]).toBe('guides/install');
		expect(threeWayPaths).toContain('guides/typo');
	});

	it('falls back to 2-way lexical when the embedding provider errors', async () => {
		const install = fixtures.pages['guides/install']!;
		await insertChunk({
			pageId: install.id,
			pagePath: install.path,
			heading: 'Install',
			anchor: 'install',
			content: 'installation instructions',
			embedding: embeddingVector(1)
		});
		configureEmbeddingEnv();
		const failingFetch = (async () => {
			throw new Error('provider down');
		}) as unknown as typeof fetch;
		const outcome = await searchPublicDocsHybrid({
			workspaceSlug: 'default',
			query: 'installation',
			recordTelemetry: false,
			fetchImpl: failingFetch
		});
		expect(outcome).not.toBeNull();
		expect(outcome!.usedVector).toBe(false);
		expect(outcome!.results.map((item) => item.path)).toContain('guides/install');
	});

	it('matches Latin typos and zh-TW/English mixed queries via the page fallback', async () => {
		const typo = await searchPublicDocsHybrid({
			workspaceSlug: 'default',
			query: 'authentcation',
			recordTelemetry: false
		});
		expect(typo!.results.map((item) => item.path)).toContain('guides/typo');

		const cjk = await searchPublicDocsHybrid({
			workspaceSlug: 'default',
			query: '繁體中文',
			recordTelemetry: false
		});
		expect(cjk!.results.map((item) => item.path)).toContain('guides/cjk');

		const mixed = await searchPublicDocsHybrid({
			workspaceSlug: 'default',
			query: '繁體中文 install',
			recordTelemetry: false
		});
		expect(mixed!.results.map((item) => item.path)).toContain('guides/cjk');
	});

	it('filters by manifest version (default when omitted, empty for unknown)', async () => {
		const manifest = normalizeStoredDocsManifest(MANIFEST)!;
		const paths = ['guides/install', 'v1/legacy'];
		expect(applySearchVersionFilter(paths, manifest, 'v1')).toEqual(['v1/legacy']);
		expect(applySearchVersionFilter(paths, manifest, 'v2')).toEqual(['guides/install']);
		expect(applySearchVersionFilter(paths, manifest, undefined)).toEqual(['guides/install']);
		expect(applySearchVersionFilter(paths, manifest, 'nope')).toBeNull();

		const defaultVersion = await searchPublicDocsHybrid({
			workspaceSlug: 'default',
			query: 'legacy',
			recordTelemetry: false
		});
		expect(defaultVersion!.results).toHaveLength(0);
		const v1 = await searchPublicDocsHybrid({
			workspaceSlug: 'default',
			query: 'legacy',
			version: 'v1',
			recordTelemetry: false
		});
		expect(v1!.results.map((item) => item.path)).toEqual(['v1/legacy']);
		const unknown = await searchPublicDocsHybrid({
			workspaceSlug: 'default',
			query: 'legacy',
			version: 'nope',
			recordTelemetry: false
		});
		expect(unknown!.results).toEqual([]);
	});

	it('filters by manifest tab slug/label and returns nothing for unknown tabs', async () => {
		const manifest = normalizeStoredDocsManifest(MANIFEST)!;
		const paths = ['guides/install', 'api/reference'];
		expect(applySearchTabFilter(paths, manifest, 'API')).toEqual(['api/reference']);
		expect(applySearchTabFilter(paths, manifest, 'api')).toEqual(['api/reference']);
		expect(applySearchTabFilter(paths, manifest, 'Guides')).toEqual(['guides/install']);
		expect(applySearchTabFilter(paths, manifest, 'nope')).toBeNull();
		expect(applySearchTabFilter(paths, manifest, undefined)).toEqual(paths);

		const apiTab = await searchPublicDocsHybrid({
			workspaceSlug: 'default',
			query: 'widgets',
			tab: 'API',
			recordTelemetry: false
		});
		expect(apiTab!.results.map((item) => item.path)).toEqual(['api/reference']);
		const wrongTab = await searchPublicDocsHybrid({
			workspaceSlug: 'default',
			query: 'widgets',
			tab: 'Guides',
			recordTelemetry: false
		});
		expect(wrongTab!.results).toEqual([]);
		const unknownTab = await searchPublicDocsHybrid({
			workspaceSlug: 'default',
			query: 'widgets',
			tab: 'nope',
			recordTelemetry: false
		});
		expect(unknownTab!.results).toEqual([]);
	});

	it('treats lang as a reserved no-op in Phase 1', async () => {
		const withoutLang = await searchPublicDocsHybrid({
			workspaceSlug: 'default',
			query: 'installation',
			recordTelemetry: false
		});
		const withLang = await searchPublicDocsHybrid({
			workspaceSlug: 'default',
			query: 'installation',
			lang: 'zh-TW',
			recordTelemetry: false
		});
		expect(withLang!.results).toEqual(withoutLang!.results);
	});

	it('never returns private, draft, manifest-excluded or cross-org pages', async () => {
		const outcome = await searchPublicDocsHybrid({
			workspaceSlug: 'default',
			query: 'canary',
			recordTelemetry: false
		});
		expect(outcome).not.toBeNull();
		const paths = outcome!.results.map((item) => item.path);
		expect(paths).not.toContain('private/secret');
		expect(paths).not.toContain('draft/wip');
		expect(paths).not.toContain('secret/excluded');
		expect(
			await searchPublicDocsHybrid({ workspaceSlug: 'other-org-ws', query: 'canary' })
		).toBeNull();
	});

	it('respects frontmatter boost in ranking', async () => {
		const boostA = fixtures.pages['guides/boost-a']!;
		const boostB = fixtures.pages['guides/boost-b']!;
		await insertChunk({
			pageId: boostA.id,
			pagePath: boostA.path,
			heading: 'Boost',
			anchor: 'boost',
			content: 'identical boost content'
		});
		await insertChunk({
			pageId: boostB.id,
			pagePath: boostB.path,
			heading: 'Boost',
			anchor: 'boost',
			content: 'identical boost content'
		});
		const outcome = await searchPublicDocsHybrid({
			workspaceSlug: 'default',
			query: 'identical boost',
			recordTelemetry: false
		});
		const paths = outcome!.results.map((item) => item.path);
		expect(paths.indexOf('guides/boost-b')).toBeLessThan(paths.indexOf('guides/boost-a'));
	});

	it('returns HTTP 400 when q exceeds the configured maximum length', async () => {
		const response = await invokeSearch({ q: 'x'.repeat(resolvePublicSearchLimits().maxQueryChars + 1) });
		expect(response.status).toBe(400);
		const body = (await response.json()) as { error?: string };
		expect(body.error).toMatch(/at most/i);
	});

	it('clamps limit to 1..50 with a default of 20', async () => {
		const limits = resolvePublicSearchLimits();
		expect(clampPublicSearchLimit(undefined, limits)).toBe(20);
		expect(clampPublicSearchLimit('0', limits)).toBe(1);
		expect(clampPublicSearchLimit('-4', limits)).toBe(1);
		expect(clampPublicSearchLimit('999', limits)).toBe(50);
		expect(clampPublicSearchLimit('abc', limits)).toBe(20);

		const response = await invokeSearch({ q: 'installation', limit: '1' });
		expect(response.status).toBe(200);
		expect((await readResults(response)).length).toBeLessThanOrEqual(1);
	});

	it('returns 429 with Retry-After after the anonymous bucket overflows', async () => {
		process.env.SEARCH_RATE_LIMIT_ANON_PER_MIN = '2';
		resetRouteRateLimitsForTests();
		const first = await invokeSearch({ q: 'installation', client: '203.0.113.5' });
		const second = await invokeSearch({ q: 'installation', client: '203.0.113.5' });
		const third = await invokeSearch({ q: 'installation', client: '203.0.113.5' });
		expect(first.status).toBe(200);
		expect(second.status).toBe(200);
		expect(third.status).toBe(429);
		expect(third.headers.get('retry-after')).toBeTruthy();
		// Limiter buckets are keyed on a hash, never the raw client address.
		const hashed = hashClientAddress('203.0.113.5');
		expect(hashed).not.toContain('203.0.113.5');
		expect(hashed).toMatch(/^[0-9a-f]{32}$/);
	});

	it('rate-limits authenticated callers per user (120/min default)', async () => {
		process.env.SEARCH_RATE_LIMIT_USER_PER_MIN = '1';
		resetRouteRateLimitsForTests();
		const user = { id: userId, email: 'search-user@example.com', name: 'Search User' };
		const first = await invokeSearch({ q: 'installation', user });
		const second = await invokeSearch({ q: 'installation', user });
		const anonymous = await invokeSearch({ q: 'installation', client: '203.0.113.9' });
		expect(first.status).toBe(200);
		expect(second.status).toBe(429);
		expect(anonymous.status).toBe(200);
	});

	it('emits public cache headers anonymously and private/no-store + Vary for authenticated callers', async () => {
		const anonymous = await invokeSearch({ q: 'installation' });
		expect(anonymous.headers.get('cache-control')).toContain('public');
		expect(anonymous.headers.get('vary')?.toLowerCase()).toContain('cookie');

		const authenticated = await invokeSearch({
			q: 'installation',
			user: { id: userId, email: 'search-user@example.com', name: 'Search User' }
		});
		expect(authenticated.headers.get('cache-control')).toBe('private, no-store');
		expect(authenticated.headers.get('vary')?.toLowerCase()).toContain('cookie');
	});

	it('bypasses shared caches for authenticated search (never writes them)', async () => {
		resetCacheMetricsForTests();
		await invokeSearch({ q: 'installation' });
		await invokeSearch({ q: 'installation' });
		const afterAnonymous = getCacheMetrics();
		expect(afterAnonymous.hits).toBeGreaterThan(0);

		const setsBefore = afterAnonymous.sets;
		const hitsBefore = afterAnonymous.hits;
		const computesBefore = afterAnonymous.computeCount;
		await invokeSearch({
			q: 'installation',
			user: { id: userId, email: 'search-user@example.com', name: 'Search User' }
		});
		const afterAuthenticated = getCacheMetrics();
		// A bypassed request touches no shared cache: no new sets, no cache hits.
		expect(afterAuthenticated.sets).toBe(setsBefore);
		expect(afterAuthenticated.hits).toBe(hitsBefore);
		expect(afterAuthenticated.computeCount).toBe(computesBefore);
	});

	it('records search_analytics + public_search events without raw IPs and tags crawlers as bot', async () => {
		await invokeSearch({ q: 'installation', client: '198.51.100.7' });
		const analytics = await getPool().query<{
			query: string;
			result_count: number;
			zero_result: boolean;
			duration_ms: number;
			clicked_page_id: string | null;
			user_id: string | null;
			scope: string;
		}>(
			`SELECT query, result_count, zero_result, duration_ms, clicked_page_id, user_id, scope
			 FROM search_analytics ORDER BY created_at DESC LIMIT 1`
		);
		const row = analytics.rows[0]!;
		expect(row.query).toBe('installation');
		expect(row.scope).toBe('public');
		expect(row.user_id).toBeNull();
		expect(row.clicked_page_id).toBeNull();
		expect(row.zero_result).toBe(false);
		expect(Number(row.result_count)).toBeGreaterThan(0);
		expect(Number(row.duration_ms)).toBeGreaterThanOrEqual(0);

		const event = await getPool().query<{ actor_kind: string; meta: Record<string, unknown> }>(
			`SELECT actor_kind, meta FROM events WHERE type = 'public_search' ORDER BY created_at DESC LIMIT 1`
		);
		expect(event.rows[0]!.actor_kind).toBe('human');
		expect(event.rows[0]!.meta).toMatchObject({ query: 'installation', zeroResult: false });
		expect(String((event.rows[0]!.meta as Record<string, unknown>).durationMs)).toMatch(/^\d+$/);
		const metaText = JSON.stringify(event.rows[0]!.meta);
		expect(metaText).not.toContain('198.51.100.7');

		await invokeSearch({
			q: 'installation',
			client: '198.51.100.8',
			userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'
		});
		const botEvent = await getPool().query<{ actor_kind: string }>(
			`SELECT actor_kind FROM events WHERE type = 'public_search' ORDER BY created_at DESC LIMIT 1`
		);
		expect(botEvent.rows[0]!.actor_kind).toBe('bot');
		expect(resolveSearchActorKind('curl/8.0')).toBe('bot');
		expect(resolveSearchActorKind('Mozilla/5.0 (Macintosh)')).toBe('human');
		expect(resolveSearchActorKind('Googlebot/2.1', userId)).toBe('human');
	});

	it('records search_click for exposed pages, updates clicked_page_id, and stays silent for private paths', async () => {
		await invokeSearch({ q: 'installation' });
		const click = await invokeClick({
			path: 'guides/install',
			anchor: 'install',
			position: 1,
			query: 'installation'
		});
		expect(click.status).toBe(204);

		const event = await getPool().query<{ path: string; meta: Record<string, unknown> }>(
			`SELECT path, meta FROM events WHERE type = 'search_click' ORDER BY created_at DESC LIMIT 1`
		);
		expect(event.rows[0]!.path).toBe('guides/install');
		expect(event.rows[0]!.meta).toMatchObject({
			position: 1,
			path: 'guides/install',
			anchor: 'install',
			query: 'installation'
		});

		const analytics = await getPool().query<{ clicked_page_id: string | null }>(
			`SELECT clicked_page_id FROM search_analytics ORDER BY created_at DESC LIMIT 1`
		);
		expect(analytics.rows[0]!.clicked_page_id).toBe(fixtures.pages['guides/install']!.id);

		const before = await getPool().query<{ count: number }>(
			`SELECT count(*)::int AS count FROM events WHERE type = 'search_click'`
		);
		const privateClick = await invokeClick({
			path: 'private/secret',
			anchor: 'secret',
			position: 1
		});
		expect(privateClick.status).toBe(204);
		const after = await getPool().query<{ count: number }>(
			`SELECT count(*)::int AS count FROM events WHERE type = 'search_click'`
		);
		expect(Number(after.rows[0]!.count)).toBe(Number(before.rows[0]!.count));

		const invalid = await invokeClick({ path: 'guides/install', position: 999 });
		expect(invalid.status).toBe(400);
	});
});
