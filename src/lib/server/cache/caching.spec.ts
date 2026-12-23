import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getPool, withTx } from '../db/client.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { insertPage } from '../repositories/page.repo.js';
import { insertWorkspace, updateWorkspaceDocsManifest } from '../repositories/workspace.repo.js';
import { DEFAULT_ORGANIZATION_ID } from '../repositories/organization.repo.js';
import {
	computePublicDocsEtag,
	getPublicDocsShell,
	loadPublicDocsPage,
	PUBLIC_DOCS_HTML_CACHE_CONTROL,
	resolvePublicDocsHtmlCacheControl
} from '../services/public-docs.service.js';
import { runWithTenantContext } from '../db/tenant-context.js';
import {
	buildCacheKey,
	cacheGetOrSet,
	clearL1CacheForTests,
	getCacheMetrics,
	resetCacheMetricsForTests,
	resetCacheStoreForTests
} from './cache-store.js';
import { saveWorkspaceDocsSnippet } from '../services/docs-snippet.service.js';
import { upsertWorkspaceMember } from '../repositories/membership.repo.js';
import { registerNativeUser } from '../repositories/user.repo.js';

loadTestEnv();

const ORG_B_ID = '00000000-0000-4000-8000-0000000000c2';

function countQueriesMatching(pattern: RegExp): { stop: () => number } {
	const pool = getPool();
	const original = pool.query.bind(pool) as (...args: unknown[]) => unknown;
	let count = 0;
	(pool as unknown as { query: (...args: unknown[]) => unknown }).query = (...args: unknown[]) => {
		const text =
			typeof args[0] === 'string'
				? args[0]
				: ((args[0] as { text?: string })?.text ?? '');
		if (pattern.test(text)) count += 1;
		return original(...args);
	};
	return {
		stop: () => {
			(pool as unknown as { query: typeof original }).query = original;
			return count;
		}
	};
}

describe.skipIf(!hasTestDatabaseUrl())('E18 caching, revisions, ETag and Redis degradation', () => {
	beforeAll(async () => {
		await resetTestDatabase();
		resetCacheStoreForTests();
		delete process.env.REDIS_URL;
		delete process.env.PUBLIC_DOCS_CDN_MAX_AGE;
		await updateWorkspaceDocsManifest('default', {
			name: 'Cache Docs',
			navigation: { groups: [{ group: 'Guides', pages: ['docs/guide'] }] }
		});
		const now = new Date().toISOString();
		await insertPage({
			workspaceId: 'default',
			path: 'docs/guide',
			title: 'Cache Guide',
			description: 'Cached public guide',
			icon: '📘',
			content: '# Cache Guide\n\nCACHE_GUIDE_BODY alpha',
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'docs/other',
			title: 'Other Page',
			description: '',
			icon: '',
			content: '# Other\n\nOTHER_BODY',
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
	});

	afterAll(async () => {
		delete process.env.REDIS_URL;
		delete process.env.PUBLIC_DOCS_CDN_MAX_AGE;
		resetCacheStoreForTests();
		resetCacheMetricsForTests();
		await closeTestDatabase();
	});

	it('warm public page/shell/markdown loads avoid pages.content queries and expose cache metrics', async () => {
		resetCacheMetricsForTests();
		const cold = await loadPublicDocsPage('default', 'docs/guide');
		expect(cold?.page?.html).toContain('CACHE_GUIDE_BODY');
		expect(cold?.etag).toBeTruthy();
		expect(cold?.etag).toMatch(/^"\d+-[A-Za-z0-9_-]{24}"$/);
		const firstShell = await getPublicDocsShell('default');
		expect(firstShell?.groups.length).toBeGreaterThan(0);
		const warmMetrics = getCacheMetrics();
		expect(warmMetrics.l1Entries).toBeGreaterThan(0);
		expect(warmMetrics.l1Bytes).toBeGreaterThan(0);

		const pageQueries = countQueriesMatching(/from "pages"/i);
		const contentQueries = countQueriesMatching(/select[^]*"content"[^]*from "pages"/i);
		const warm = await loadPublicDocsPage('default', 'docs/guide');
		expect(warm?.page?.title).toBe('Cache Guide');
		const shell = await getPublicDocsShell('default');
		expect(shell?.groups.length).toBeGreaterThan(0);
		const pageCount = pageQueries.stop();
		const contentCount = contentQueries.stop();
		expect(pageCount).toBe(0);
		expect(contentCount).toBe(0);

		// Shell/sidebar summary query never selects content even on a cold miss.
		clearL1CacheForTests();
		const contentOnCold = countQueriesMatching(/select[^]*"content"[^]*from "pages"/i);
		const coldShell = await getPublicDocsShell('default');
		expect(coldShell?.groups.length).toBeGreaterThan(0);
		expect(contentOnCold.stop()).toBe(0);

		// Raw .md record is cached by revision too.
		const mdCold = await loadPublicDocsPage('default', 'docs/guide');
		expect(mdCold?.page?.html).toContain('CACHE_GUIDE_BODY');
		const mdQueries = countQueriesMatching(/from "pages"/i);
		const mdWarm = await loadPublicDocsPage('default', 'docs/guide');
		expect(mdWarm?.page?.title).toBe('Cache Guide');
		expect(mdQueries.stop()).toBe(0);

		const metrics = getCacheMetrics();
		expect(metrics.hits).toBeGreaterThan(0);
		expect(metrics.computeCount).toBeGreaterThan(0);
	});

	it('single-flight coalesces concurrent cache misses for identical keys', async () => {
		clearL1CacheForTests();
		resetCacheMetricsForTests();
		let computes = 0;
		const key = buildCacheKey(['test', 'single-flight', Date.now()]);
		const results = await Promise.all(
			Array.from({ length: 5 }, () =>
				cacheGetOrSet(key, 60_000, async () => {
					computes += 1;
					await new Promise((resolve) => setTimeout(resolve, 20));
					return { value: 42 };
				})
			)
		);
		expect(computes).toBe(1);
		expect(results.every((result) => result.value === 42)).toBe(true);
		const metrics = getCacheMetrics();
		expect(metrics.singleFlightCoalesced).toBeGreaterThanOrEqual(4);
		expect(metrics.computeCount).toBe(1);
		expect(metrics.computeAvgMs).toBeGreaterThanOrEqual(0);
	});

	it('increments content_revision in-transaction and invalidates warm caches on unpublish/republish', async () => {
		const before = await getPool().query<{ content_revision: string }>(
			`SELECT content_revision FROM workspaces WHERE slug = 'default'`
		);
		const revBefore = Number(before.rows[0]?.content_revision);
		const cold = await loadPublicDocsPage('default', 'docs/guide');
		expect(cold?.page).toBeTruthy();
		const etagBefore = cold?.etag;

		// Direct SQL mutation (same path as any service/Git sync write) must bump revision via trigger.
		await getPool().query(
			`UPDATE pages SET status = 'draft' WHERE slug = 'docs/guide' AND workspace_id = (SELECT id FROM workspaces WHERE slug = 'default')`
		);
		const afterUnpublish = await getPool().query<{ content_revision: string }>(
			`SELECT content_revision FROM workspaces WHERE slug = 'default'`
		);
		const revAfter = Number(afterUnpublish.rows[0]?.content_revision);
		expect(revAfter).toBeGreaterThan(revBefore);
		expect(await loadPublicDocsPage('default', 'docs/guide')).toBeNull();

		await getPool().query(
			`UPDATE pages SET status = 'published', content = '# Cache Guide\\n\\nCACHE_GUIDE_BODY beta' WHERE slug = 'docs/guide' AND workspace_id = (SELECT id FROM workspaces WHERE slug = 'default')`
		);
		const republished = await loadPublicDocsPage('default', 'docs/guide');
		expect(republished?.page?.html).toContain('CACHE_GUIDE_BODY beta');
		expect(republished?.etag).not.toBe(etagBefore);
		const shellAfter = await getPublicDocsShell('default');
		expect(shellAfter).toBeTruthy();

		// Manifest and snippet updates also bump revision.
		const revBeforeManifest = Number(
			(
				await getPool().query<{ content_revision: string }>(
					`SELECT content_revision FROM workspaces WHERE slug = 'default'`
				)
			).rows[0]?.content_revision
		);
		await updateWorkspaceDocsManifest('default', {
			name: 'Cache Docs Updated',
			navigation: { groups: [{ group: 'Guides', pages: ['docs/guide'] }] }
		});
		const revAfterManifest = Number(
			(
				await getPool().query<{ content_revision: string }>(
					`SELECT content_revision FROM workspaces WHERE slug = 'default'`
				)
			).rows[0]?.content_revision
		);
		expect(revAfterManifest).toBeGreaterThan(revBeforeManifest);

		const revBeforeSnippet = revAfterManifest;
		await saveWorkspaceDocsSnippet(
			{ name: 'cache-snippet', title: 'Cache snippet', content: 'snippet body' },
			'default'
		);
		const revAfterSnippet = Number(
			(
				await getPool().query<{ content_revision: string }>(
					`SELECT content_revision FROM workspaces WHERE slug = 'default'`
				)
			).rows[0]?.content_revision
		);
		expect(revAfterSnippet).toBeGreaterThan(revBeforeSnippet);
	});

	it('separates caches across organizations sharing identical workspace/page paths', async () => {
		resetCacheStoreForTests();
		await getPool().query(
			`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Cache Org B', 'cache-org-b')`,
			[ORG_B_ID]
		);
		const orgBWorkspace = await runWithTenantContext({ orgId: ORG_B_ID }, () =>
			withTx(async () => {
				const workspace = await insertWorkspace({
					organizationId: ORG_B_ID,
					slug: 'default',
					name: 'Org B Default',
					description: '',
					icon: '📗',
					homePath: 'home',
					showDraftsInSidebar: true,
					isDefault: true,
					now: new Date().toISOString()
				});
				await updateWorkspaceDocsManifest('default', {
					name: 'Org B Docs',
					navigation: { groups: [{ group: 'Guides', pages: ['docs/guide'] }] }
				});
				await insertPage({
					workspaceId: 'default',
					path: 'docs/guide',
					title: 'Org B Guide',
					description: '',
					icon: '',
					content: '# Org B Guide\n\nORG_B_CONTENT',
					tags: [],
					publishState: 'published',
					outboundTargets: [],
					now: new Date().toISOString(),
					visibility: 'public'
				});
				return workspace;
			})
		);
		expect(orgBWorkspace.id).toBeTruthy();

		const orgA = await runWithTenantContext({ orgId: DEFAULT_ORGANIZATION_ID }, () =>
			loadPublicDocsPage('default', 'docs/guide')
		);
		const orgB = await runWithTenantContext({ orgId: ORG_B_ID }, () =>
			loadPublicDocsPage('default', 'docs/guide')
		);
		expect(orgA?.page?.html).toContain('CACHE_GUIDE_BODY');
		expect(orgB?.page?.html).toContain('ORG_B_CONTENT');
		expect(orgA?.page?.html).not.toContain('ORG_B_CONTENT');
		expect(orgB?.page?.html).not.toContain('CACHE_GUIDE_BODY');
		expect(orgA?.etag).not.toBe(orgB?.etag);

		// Warm both again under opposite order to ensure no cache key collision.
		const orgB2 = await runWithTenantContext({ orgId: ORG_B_ID }, () =>
			loadPublicDocsPage('default', 'docs/guide')
		);
		const orgA2 = await runWithTenantContext({ orgId: DEFAULT_ORGANIZATION_ID }, () =>
			loadPublicDocsPage('default', 'docs/guide')
		);
		expect(orgB2?.page?.title).toBe('Org B Guide');
		expect(orgA2?.page?.title).toBe('Cache Guide');
	});

	it('increments organizations.permission_revision on role/member changes', async () => {
		const user = await registerNativeUser({
			email: 'cache-perm@example.com',
			name: 'Cache Perm',
			password: 'password123',
			avatarColor: '#0ea5e9'
		});
		const before = await getPool().query<{ permission_revision: string }>(
			`SELECT permission_revision FROM organizations WHERE id = $1`,
			[DEFAULT_ORGANIZATION_ID]
		);
		const workspaceId = (
			await getPool().query<{ id: string }>(
				`SELECT id FROM workspaces WHERE slug = 'default'`
			)
		).rows[0]!.id;
		await upsertWorkspaceMember({
			workspaceId,
			userId: user.user.id,
			roleSlug: 'viewer'
		});
		const after = await getPool().query<{ permission_revision: string }>(
			`SELECT permission_revision FROM organizations WHERE id = $1`,
			[DEFAULT_ORGANIZATION_ID]
		);
		expect(Number(after.rows[0]?.permission_revision)).toBeGreaterThan(
			Number(before.rows[0]?.permission_revision)
		);
	});

	it('degrades gracefully when Redis L2 is unavailable and keeps serving public docs', async () => {
		resetCacheStoreForTests();
		process.env.REDIS_URL = 'redis://127.0.0.1:1/0';
		process.env.PUBLIC_DOCS_CDN_MAX_AGE = '600';
		try {
			const loaded = await loadPublicDocsPage('default', 'docs/guide');
			expect(loaded?.page?.html).toContain('CACHE_GUIDE_BODY');
			const metrics = getCacheMetrics();
			expect(metrics.l2Enabled).toBe(true);
			expect(metrics.errors).toBeGreaterThan(0);
			expect(metrics.l2Healthy).toBe(false);
			expect(PUBLIC_DOCS_HTML_CACHE_CONTROL).toBe('public, max-age=0, must-revalidate');
			expect(resolvePublicDocsHtmlCacheControl()).toBe(
				'public, max-age=0, must-revalidate, s-maxage=600'
			);
		} finally {
			delete process.env.REDIS_URL;
			delete process.env.PUBLIC_DOCS_CDN_MAX_AGE;
			resetCacheStoreForTests();
		}
	});

	it('bypasses shared cache writes for authenticated/private option and computes ETag from revision/path/buildId', async () => {
		resetCacheStoreForTests();
		resetCacheMetricsForTests();
		const loaded = await loadPublicDocsPage('default', 'docs/guide', { bypassCache: true });
		expect(loaded?.page?.html).toContain('CACHE_GUIDE_BODY');
		const metrics = getCacheMetrics();
		expect(metrics.sets).toBe(0);

		const rev = Number(
			(
				await getPool().query<{ content_revision: string }>(
					`SELECT content_revision FROM workspaces WHERE slug = 'default'`
				)
			).rows[0]?.content_revision
		);
		const etagA = computePublicDocsEtag({
			contentRevision: rev,
			workspaceSlug: 'default',
			pagePath: 'docs/guide',
			buildId: 'build-a'
		});
		const etagB = computePublicDocsEtag({
			contentRevision: rev,
			workspaceSlug: 'default',
			pagePath: 'docs/guide',
			buildId: 'build-b'
		});
		const etagPath = computePublicDocsEtag({
			contentRevision: rev,
			workspaceSlug: 'default',
			pagePath: 'docs/other',
			buildId: 'build-a'
		});
		expect(etagA).not.toBe(etagB);
		expect(etagA).not.toBe(etagPath);
		expect(etagA).toMatch(/^"\d+-[A-Za-z0-9_-]{24}"$/);
		vi.restoreAllMocks();
	});
});
