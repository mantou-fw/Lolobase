import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import {
	createSingleLink,
	deleteLinksForPage,
	findBacklinks,
	findBrokenLinksByWorkspace,
	findOutboundLinks,
	listAllGraphEdges,
	replaceOutboundLinksForPage
} from './link.repo.js';
import {
	deletePageById,
	findAllPages,
	findPageByPath,
	insertPage
} from './page.repo.js';
import { insertWorkspace } from './workspace.repo.js';

loadTestEnv();

describe.skipIf(!hasTestDatabaseUrl())('link.repo (PostgreSQL)', () => {
	const ws = 'p0b-links';
	let pageA = '';
	let pageB = '';
	let pageC = '';

	const createPage = async (path: string, title: string) => {
		const page = await insertPage({
			workspaceId: ws,
			path,
			title,
			description: `${title} description`,
			icon: '🔗',
			content: `# ${title}`,
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now: new Date().toISOString(),
			reason: 'Link test setup'
		});
		return page.id;
	};

	beforeAll(async () => {
		await resetTestDatabase();
		await insertWorkspace({
			slug: ws,
			name: 'P0B Links',
			description: '',
			icon: '🕸️',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now: new Date().toISOString()
		});
		pageA = await createPage('a', 'Page A');
		pageB = await createPage('b', 'Page B');
		pageC = await createPage('c', 'Page C');
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('stores resolved and broken outbound links with standard FK backlinks', async () => {
		await replaceOutboundLinksForPage({
			workspaceId: ws,
			sourcePageId: pageA,
			targetPaths: ['b', 'missing/future', 'b']
		});

		const outbound = await findOutboundLinks(pageA, ws);
		expect(outbound.map((link) => link.path)).toEqual(['b']);
		expect(outbound[0]).toMatchObject({ id: pageB, path: 'b', title: 'Page B' });

		const backlinks = await findBacklinks(pageB, ws);
		expect(backlinks.map((link) => link.path)).toEqual(['a']);
		expect(backlinks[0].id).toBe(pageA);

		const edges = await listAllGraphEdges(ws);
		expect(edges).toContainEqual({ sourcePath: 'a', targetPath: 'b' });
		expect(edges.some((edge) => edge.targetPath === 'missing/future')).toBe(false);

		const broken = await findBrokenLinksByWorkspace(ws);
		expect(broken).toContainEqual({
			sourcePageId: pageA,
			sourcePath: 'a',
			sourceTitle: 'Page A',
			targetPath: 'missing/future'
		});
		expect(broken.some((item) => item.targetPath === 'b')).toBe(false);

		// PageRow.outboundTargets mirrors all stored target slugs (resolved + broken).
		expect((await findPageByPath('a', ws))?.outboundTargets.sort()).toEqual([
			'b',
			'missing/future'
		]);
	});

	it('returns outbound links in deterministic path order regardless of insertion order', async () => {
		const sourcePageId = await createPage('order-source', 'Order Source');
		await createPage('order-z', 'Order Z');
		await createPage('order-a', 'Order A');
		await replaceOutboundLinksForPage({
			workspaceId: ws,
			sourcePageId,
			targetPaths: ['order-z', 'order-a']
		});
		expect((await findOutboundLinks(sourcePageId, ws)).map((link) => link.path)).toEqual([
			'order-a',
			'order-z'
		]);
		// Re-insert in reverse order; result must remain deterministic.
		await replaceOutboundLinksForPage({
			workspaceId: ws,
			sourcePageId,
			targetPaths: ['order-a', 'order-z']
		});
		expect((await findOutboundLinks(sourcePageId, ws)).map((link) => link.path)).toEqual([
			'order-a',
			'order-z'
		]);
	});

	it('reconnects broken links when target pages are created, deleted, and recreated', async () => {
		const futureId = await createPage('missing/future', 'Future Page');
		expect((await findOutboundLinks(pageA, ws)).map((link) => link.path)).toEqual([
			'b',
			'missing/future'
		]);
		expect((await findBacklinks(futureId, ws)).map((link) => link.path)).toEqual(['a']);
		expect(
			(await findBrokenLinksByWorkspace(ws)).some(
				(item) => item.sourcePath === 'a' && item.targetPath === 'missing/future'
			)
		).toBe(false);

		// Deleting a target page sets target_page_id NULL via FK, turning the edge broken.
		await deletePageById(futureId, ws);
		expect(
			(await findBrokenLinksByWorkspace(ws)).some(
				(item) => item.sourcePath === 'a' && item.targetPath === 'missing/future'
			)
		).toBe(true);
		expect((await findOutboundLinks(pageA, ws)).map((link) => link.path)).toEqual(['b']);

		// Recreating the path reconnects the existing source edge automatically.
		await createPage('missing/future', 'Future Page Recreated');
		expect((await findOutboundLinks(pageA, ws)).map((link) => link.path)).toEqual([
			'b',
			'missing/future'
		]);
	});

	it('creates single links, deletes by page/workspace, and enforces tenant isolation', async () => {
		await createSingleLink(pageC, pageA, ws);
		expect((await findBacklinks(pageA, ws)).map((link) => link.path)).toContain('c');

		// Self-link is ignored.
		await createSingleLink(pageC, pageC, ws);
		expect((await findOutboundLinks(pageC, ws)).map((link) => link.path)).not.toContain('c');

		// Cross-workspace calls cannot see or create links for pages in another tenant.
		await insertWorkspace({
			slug: 'p0b-links-other',
			name: 'Other Links',
			description: '',
			icon: '🕸️',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now: new Date().toISOString()
		});
		expect(await findAllPages('p0b-links-other')).toEqual([]);
		expect(await findOutboundLinks(pageA, 'p0b-links-other')).toEqual([]);
		expect(await findBacklinks(pageB, 'p0b-links-other')).toEqual([]);
		expect(await listAllGraphEdges('p0b-links-other')).toEqual([]);
		expect(await findBrokenLinksByWorkspace('p0b-links-other')).toEqual([]);

		await createSingleLink(pageA, pageC, 'p0b-links-other');
		await expect(
			replaceOutboundLinksForPage({
				workspaceId: 'p0b-links-other',
				sourcePageId: pageA,
				targetPaths: ['c']
			})
		).rejects.toThrow(/Page not found/);

		await deleteLinksForPage(pageA, 'p0b-links-other');
		expect((await findOutboundLinks(pageA, ws)).length).toBeGreaterThan(0);

		await deleteLinksForPage(pageA, ws);
		expect(await findOutboundLinks(pageA, ws)).toEqual([]);
		// deleteLinksForPage removes both outgoing and incoming edges for that page id.
		expect(await findBacklinks(pageA, ws)).toEqual([]);
	});
});
