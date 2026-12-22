import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool } from '../db/client.js';
import { isValidUuid } from '../db/record-id.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { findBacklinks, findBrokenLinksByWorkspace, findOutboundLinks } from './link.repo.js';
import {
	countPagesByWorkspace,
	deletePageById,
	findAllPages,
	findPageById,
	findPageByPath,
	findPagesByPaths,
	insertPage,
	replacePageTags,
	searchPagesFullTextBm25,
	updatePageRecord
} from './page.repo.js';
import { listVersionsByPageId } from './version.repo.js';
import { insertWorkspace } from './workspace.repo.js';

loadTestEnv();

describe.skipIf(!hasTestDatabaseUrl())('page.repo (PostgreSQL)', () => {
	const ws = 'p0b-pages';
	let targetId = '';
	let sourceId = '';
	let referrerId = '';

	beforeAll(async () => {
		await resetTestDatabase();
		await insertWorkspace({
			slug: ws,
			name: 'P0B Pages',
			description: '',
			icon: '📄',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now: new Date().toISOString()
		});
		await insertWorkspace({
			slug: 'p0b-pages-other',
			name: 'P0B Pages Other',
			description: '',
			icon: '📄',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now: new Date().toISOString()
		});
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('creates a page atomically with tags, version, resolved/broken links, and search vector', async () => {
		const target = await insertPage({
			workspaceId: ws,
			path: 'target',
			title: 'Target Page',
			description: 'Target description',
			icon: '🎯',
			content: 'Target content uniquetargettoken',
			tags: ['target-tag'],
			publishState: 'published',
			outboundTargets: [],
			now: new Date().toISOString()
		});
		targetId = target.id;
		expect(isValidUuid(targetId)).toBe(true);

		const source = await insertPage({
			workspaceId: ws,
			path: 'source',
			title: 'Source Page',
			description: 'Source description',
			icon: '📄',
			content: '# Source\n\nBody has bodyneedle and links.',
			tags: ['Alpha Tag', 'beta'],
			publishState: 'draft',
			outboundTargets: ['target', 'ghost/page'],
			now: new Date().toISOString(),
			reason: 'Initial source'
		});
		sourceId = source.id;

		expect(source.path).toBe('source');
		expect(source.publishState).toBe('draft');
		expect(source.tags).toEqual(['alpha-tag', 'beta']);
		expect(source.outboundTargets).toEqual(['ghost/page', 'target']);
		expect((await findPageByPath('source', ws))?.id).toBe(source.id);
		expect((await findPageById(source.id, ws))?.title).toBe('Source Page');
		expect((await findPagesByPaths(['source', 'target'], ws)).map((p) => p.path).sort()).toEqual([
			'source',
			'target'
		]);

		const versions = await listVersionsByPageId(source.id, ws);
		expect(versions).toHaveLength(1);
		expect(versions[0]).toMatchObject({
			versionNumber: 1,
			action: 'created',
			path: 'source',
			reason: 'Initial source',
			tags: ['alpha-tag', 'beta']
		});

		const outbound = await findOutboundLinks(source.id, ws);
		expect(outbound.map((link) => link.path)).toEqual(['target']);
		expect((await findBacklinks(targetId, ws)).map((link) => link.path)).toEqual(['source']);
		expect(await findBrokenLinksByWorkspace(ws)).toContainEqual(
			expect.objectContaining({ sourcePath: 'source', targetPath: 'ghost/page' })
		);

		const dbPage = await getPool().query<{
			search_vector: string;
			frontmatter: { tags?: string[] };
			workspace_id: string;
		}>(
			`SELECT search_vector::text AS search_vector, frontmatter, workspace_id
			 FROM pages WHERE id = $1`,
			[source.id]
		);
		expect(dbPage.rows[0]?.frontmatter.tags).toEqual(['alpha-tag', 'beta']);
		expect(dbPage.rows[0]?.workspace_id).not.toBe(ws);

		const searchMatches = await getPool().query<{
			title: boolean;
			content: boolean;
			frontmatter: boolean;
		}>(
			`SELECT
				search_vector @@ websearch_to_tsquery('simple', 'Source Page') AS title,
				search_vector @@ websearch_to_tsquery('simple', 'bodyneedle') AS content,
				search_vector @@ websearch_to_tsquery('simple', 'alpha-tag') AS frontmatter
			 FROM pages WHERE id = $1`,
			[source.id]
		);
		expect(searchMatches.rows[0]).toEqual({ title: true, content: true, frontmatter: true });
	});

	it('updates page, appends a version, moves inbound links, and rolls back on version conflict', async () => {
		const now = new Date().toISOString();
		const referrer = await insertPage({
			workspaceId: ws,
			path: 'referrer',
			title: 'Referrer',
			description: '',
			icon: '↩️',
			content: 'Links to [[source]]',
			tags: [],
			publishState: 'published',
			outboundTargets: ['source'],
			now
		});
		referrerId = referrer.id;
		expect((await findBacklinks(sourceId, ws)).map((link) => link.path)).toEqual(['referrer']);

		const updated = await updatePageRecord({
			workspaceId: ws,
			id: sourceId,
			path: 'moved/source',
			title: 'Source v2',
			description: 'Updated description',
			icon: '📄',
			content: 'Updated content with bodyneedle2',
			tags: ['gamma'],
			publishState: 'published',
			outboundTargets: ['target', 'missing/new'],
			now: new Date().toISOString(),
			action: 'moved',
			reason: 'Moved and edited'
		});
		expect(updated.path).toBe('moved/source');
		expect(updated.title).toBe('Source v2');
		expect(updated.tags).toEqual(['gamma']);
		expect(await findPageByPath('source', ws)).toBeNull();
		expect((await findPageByPath('moved/source', ws))?.id).toBe(sourceId);

		const versions = await listVersionsByPageId(sourceId, ws);
		expect(versions.map((v) => ({ n: v.versionNumber, action: v.action }))).toEqual([
			{ n: 2, action: 'moved' },
			{ n: 1, action: 'created' }
		]);
		expect(versions[0].reason).toBe('Moved and edited');

		// Referrer's inbound link follows the moved page path.
		expect((await findBacklinks(sourceId, ws)).map((link) => link.path)).toEqual(['referrer']);
		const linkRow = await getPool().query<{ target_slug: string; target_page_id: string }>(
			`SELECT target_slug, target_page_id FROM page_links WHERE source_page_id = $1`,
			[referrerId]
		);
		expect(linkRow.rows[0]).toEqual({
			target_slug: 'moved/source',
			target_page_id: sourceId
		});

		expect((await findOutboundLinks(sourceId, ws)).map((link) => link.path)).toEqual(['target']);
		expect(await findBrokenLinksByWorkspace(ws)).toContainEqual(
			expect.objectContaining({ sourcePath: 'moved/source', targetPath: 'missing/new' })
		);

		const gammaSearch = await getPool().query<{ matched: boolean }>(
			`SELECT search_vector @@ websearch_to_tsquery('simple', 'gamma') AS matched
			 FROM pages WHERE id = $1`,
			[sourceId]
		);
		expect(gammaSearch.rows[0]?.matched).toBe(true);

		// Forcing a duplicate version number must roll back the page update too.
		await expect(
			updatePageRecord({
				workspaceId: ws,
				id: sourceId,
				path: 'should-not-persist',
				title: 'Should Rollback',
				description: 'rollback',
				icon: '❌',
				content: 'rollback content',
				tags: ['rollback'],
				publishState: 'draft',
				outboundTargets: [],
				now: new Date().toISOString(),
				versionNumber: 2,
				action: 'updated',
				reason: 'duplicate version'
			})
		).rejects.toThrow();

		const afterRollback = await findPageById(sourceId, ws);
		expect(afterRollback?.path).toBe('moved/source');
		expect(afterRollback?.title).toBe('Source v2');
		expect(afterRollback?.tags).toEqual(['gamma']);
		expect(await listVersionsByPageId(sourceId, ws)).toHaveLength(2);
		expect((await findOutboundLinks(sourceId, ws)).map((link) => link.path)).toEqual(['target']);

		const rollbackTags = await getPool().query<{ count: number }>(
			`SELECT count(*)::int AS count FROM page_tags WHERE page_id = $1`,
			[sourceId]
		);
		expect(rollbackTags.rows[0]?.count).toBe(1);
	});

	it('enforces workspace isolation, updates searchable tags, and cascades deletes safely', async () => {
		await replacePageTags(sourceId, ['delta', 'Epsilon'], ws);
		expect((await findPageById(sourceId, ws))?.tags).toEqual(['delta', 'epsilon']);
		const tagSearch = await getPool().query<{ matched: boolean }>(
			`SELECT search_vector @@ websearch_to_tsquery('simple', 'epsilon') AS matched
			 FROM pages WHERE id = $1`,
			[sourceId]
		);
		expect(tagSearch.rows[0]?.matched).toBe(true);

		// Cross-workspace reads/writes must not see or mutate this tenant's page.
		expect(await findAllPages('p0b-pages-other')).toEqual([]);
		expect(await findPageByPath('moved/source', 'p0b-pages-other')).toBeNull();
		expect(await findPageById(sourceId, 'p0b-pages-other')).toBeNull();
		expect(await findPagesByPaths(['target'], 'p0b-pages-other')).toEqual([]);
		await expect(
			updatePageRecord({
				workspaceId: 'p0b-pages-other',
				id: sourceId,
				path: 'moved/source',
				title: 'Hijacked',
				description: '',
				icon: '',
				content: '',
				tags: [],
				publishState: 'published',
				outboundTargets: [],
				now: new Date().toISOString()
			})
		).rejects.toThrow(/Page not found/);
		await deletePageById(sourceId, 'p0b-pages-other');
		expect((await findPageById(sourceId, ws))?.title).toBe('Source v2');

		const counts = await countPagesByWorkspace();
		expect(counts.get(ws)).toBe(3);
		expect(counts.get('default')).toBe(5);
		expect(counts.get('p0b-pages-other') ?? 0).toBe(0);

		const scores = await searchPagesFullTextBm25('Source v2', ws);
		expect(scores.get(sourceId) ?? 0).toBeGreaterThan(0);
		expect(await searchPagesFullTextBm25('Source v2', 'p0b-pages-other')).toEqual(new Map());

		// Delete source: its versions/tags/outbound links cascade; inbound referrer edge becomes broken.
		await deletePageById(sourceId, ws);
		expect(await findPageById(sourceId, ws)).toBeNull();
		const dbCounts = await getPool().query<{
			versions: number;
			page_tags: number;
			page_links: number;
		}>(
			`SELECT
				(SELECT count(*)::int FROM page_versions WHERE page_id = $1) AS versions,
				(SELECT count(*)::int FROM page_tags WHERE page_id = $1) AS page_tags,
				(SELECT count(*)::int FROM page_links WHERE source_page_id = $1) AS page_links`,
			[sourceId]
		);
		expect(dbCounts.rows[0]).toEqual({ versions: 0, page_tags: 0, page_links: 0 });
		expect(await findBrokenLinksByWorkspace(ws)).toContainEqual(
			expect.objectContaining({ sourcePath: 'referrer', targetPath: 'moved/source' })
		);
	});

	it('M-02: reconnect inbound links that already pointed at the new slug when a page is renamed', async () => {
		const now = new Date().toISOString();
		const target = await insertPage({
			workspaceId: ws,
			path: 'rename-old',
			title: 'Rename Target',
			description: '',
			icon: '',
			content: 'target',
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now
		});
		const referrer = await insertPage({
			workspaceId: ws,
			path: 'rename-referrer',
			title: 'Rename Referrer',
			description: '',
			icon: '',
			content: 'Links to [[rename-new]]',
			tags: [],
			publishState: 'published',
			outboundTargets: ['rename-new'],
			now
		});
		const before = await getPool().query<{ target_page_id: string | null; target_slug: string }>(
			`SELECT target_page_id, target_slug FROM page_links
			 WHERE source_page_id = $1 AND target_slug = 'rename-new'`,
			[referrer.id]
		);
		expect(before.rows[0]).toEqual({ target_page_id: null, target_slug: 'rename-new' });

		await updatePageRecord({
			workspaceId: ws,
			id: target.id,
			path: 'rename-new',
			title: 'Rename Target',
			description: '',
			icon: '',
			content: 'target',
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now: new Date().toISOString(),
			action: 'moved',
			reason: 'Rename to reconnect link'
		});

		const after = await getPool().query<{ target_page_id: string | null; target_slug: string }>(
			`SELECT target_page_id, target_slug FROM page_links
			 WHERE source_page_id = $1 AND target_slug = 'rename-new'`,
			[referrer.id]
		);
		expect(after.rows[0]).toEqual({ target_page_id: target.id, target_slug: 'rename-new' });
		expect((await findBacklinks(target.id, ws)).map((link) => link.path)).toEqual([
			'rename-referrer'
		]);
	});
});
