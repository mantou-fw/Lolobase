import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool } from '../db/client.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { findRoleBySlug } from '../repositories/rbac.repo.js';
import { listSearchAnalytics } from '../repositories/search.repo.js';
import { insertPage } from '../repositories/page.repo.js';
import { findWorkspaceBySlug, insertWorkspace } from '../repositories/workspace.repo.js';
import { searchPages } from './search.service.js';

loadTestEnv();

describe.skipIf(!hasTestDatabaseUrl())('search.service (PostgreSQL FTS + trigram)', () => {
	const ws = 'p0c-search';
	const otherWs = 'p0c-search-other';
	const now = new Date().toISOString();
	let wsUuid = '';
	let otherWsUuid = '';

	const addPage = async (input: {
		workspaceId?: string;
		path: string;
		title: string;
		content: string;
		visibility?: 'public' | 'workspace' | 'private';
		tags?: string[];
	}) => {
		return insertPage({
			workspaceId: input.workspaceId ?? ws,
			path: input.path,
			title: input.title,
			description: 'Search test page',
			icon: '🔍',
			content: input.content,
			tags: input.tags ?? ['search'],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: input.visibility ?? 'workspace'
		});
	};

	beforeAll(async () => {
		await resetTestDatabase();
		const created = await insertWorkspace({
			slug: ws,
			name: 'P0C Search',
			description: '',
			icon: '🔍',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now
		});
		wsUuid = created.id;
		const other = await insertWorkspace({
			slug: otherWs,
			name: 'P0C Search Other',
			description: '',
			icon: '🔍',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now
		});
		otherWsUuid = other.id;

		await addPage({
			path: 'alpha-title',
			title: 'Quantum Widget Guide',
			content: 'A practical handbook for calendars and notes.',
			tags: ['search', 'guide']
		});
		await addPage({
			path: 'beta-content',
			title: 'Calendar Handbook',
			content: 'A deep dive into quantum widget internals and deployment.',
			tags: ['search', 'handbook']
		});
		await addPage({
			path: 'quasar-public',
			title: 'Quasar Public Reference',
			content: 'Shared quasar reference material.',
			visibility: 'public'
		});
		await addPage({
			path: 'quasar-workspace',
			title: 'Quasar Workspace Notes',
			content: 'Internal workspace quasar notes.',
			visibility: 'workspace'
		});
		await addPage({
			path: 'quasar-private',
			title: 'Quasar Private Draft',
			content: 'Sensitive private quasar details.',
			visibility: 'private'
		});
		await addPage({
			workspaceId: otherWs,
			path: 'other-quantum',
			title: 'Quantum Widget Other Workspace',
			content: 'Only visible in the other workspace.'
		});
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('ranks title matches above content-only matches using ts_rank + trigram hybrid scoring', async () => {
		const results = await searchPages(
			{ query: 'Quantum Widget', tags: [], publishState: 'all', limit: 10 },
			ws
		);
		const paths = results.map((result) => result.path);
		expect(paths).toContain('alpha-title');
		expect(paths).toContain('beta-content');
		expect(paths.indexOf('alpha-title')).toBeLessThan(paths.indexOf('beta-content'));
		const titleResult = results.find((result) => result.path === 'alpha-title')!;
		const contentResult = results.find((result) => result.path === 'beta-content')!;
		expect(titleResult.score).toBeGreaterThan(contentResult.score);
		expect(titleResult.matchType).toBe('exact');
		expect(contentResult.matchType === 'exact' || contentResult.matchType === 'bm25').toBe(true);

		// Trigram/fuzzy tolerance for a typo in the title.
		const typoResults = await searchPages(
			{ query: 'Quantm Widgt', tags: [], publishState: 'all', limit: 10 },
			ws
		);
		expect(typoResults.some((result) => result.path === 'alpha-title')).toBe(true);
	});

	it('enforces workspace_id isolation and visibility permissions', async () => {
		const adminRole = await findRoleBySlug('admin', 'default');
		const viewerRole = await findRoleBySlug('viewer', 'default');
		expect(adminRole).not.toBeNull();
		expect(viewerRole).not.toBeNull();

		const anonymous = await searchPages(
			{ query: 'Quasar', tags: [], publishState: 'all', limit: 10 },
			ws
		);
		expect(anonymous.map((result) => result.path).sort()).toEqual([
			'quasar-public',
			'quasar-workspace'
		]);

		const asAdmin = await searchPages(
			{ query: 'Quasar', tags: [], publishState: 'all', limit: 10 },
			ws,
			adminRole
		);
		expect(asAdmin.map((result) => result.path)).toContain('quasar-private');

		const asViewer = await searchPages(
			{ query: 'Quasar', tags: [], publishState: 'all', limit: 10 },
			ws,
			viewerRole
		);
		expect(asViewer.map((result) => result.path)).not.toContain('quasar-private');
		expect(asViewer.map((result) => result.path)).toContain('quasar-workspace');

		const otherWorkspaceResults = await searchPages(
			{ query: 'Quantum Widget', tags: [], publishState: 'all', limit: 10 },
			otherWs
		);
		expect(otherWorkspaceResults.map((result) => result.path)).toEqual(['other-quantum']);
		expect(otherWorkspaceResults.some((result) => result.path === 'alpha-title')).toBe(false);
	});

	it('records successful and zero-result searches in search_analytics per workspace', async () => {
		const missingQuery = 'zzzz-no-such-term-9999';
		const empty = await searchPages(
			{ query: missingQuery, tags: [], publishState: 'all', limit: 10 },
			ws
		);
		expect(empty).toEqual([]);

		const zeroRows = await listSearchAnalytics(ws, { zeroResultOnly: true, limit: 50 });
		const zeroEntry = zeroRows.find((entry) => entry.query === missingQuery);
		expect(zeroEntry).toBeDefined();
		expect(zeroEntry).toMatchObject({
			workspaceId: ws,
			query: missingQuery,
			scope: 'page',
			resultCount: 0,
			zeroResult: true
		});
		expect(typeof zeroEntry?.durationMs).toBe('number');

		const dbZeroRow = await getPool().query<{
			workspace_id: string;
			query: string;
			result_count: number;
			zero_result: boolean;
		}>(
			`SELECT workspace_id, query, result_count, zero_result
			 FROM search_analytics WHERE query = $1 AND workspace_id = $2`,
			[missingQuery, wsUuid]
		);
		expect(dbZeroRow.rows[0]).toEqual({
			workspace_id: wsUuid,
			query: missingQuery,
			result_count: 0,
			zero_result: true
		});

		const successfulQuery = 'Quantum Widget';
		const successRows = await listSearchAnalytics(ws, { limit: 50 });
		const successEntry = successRows.find((entry) => entry.query === successfulQuery);
		expect(successEntry).toMatchObject({
			workspaceId: ws,
			resultCount: expect.any(Number),
			zeroResult: false
		});
		expect(successEntry!.resultCount).toBeGreaterThan(0);

		// Analytics from the other workspace are stored against that workspace UUID only.
		const otherZeroRows = await listSearchAnalytics(otherWs, { zeroResultOnly: true, limit: 50 });
		expect(otherZeroRows.every((entry) => entry.workspaceId === otherWs)).toBe(true);
		expect(otherZeroRows.some((entry) => entry.query === missingQuery)).toBe(false);
		const wsRow = await findWorkspaceBySlug(ws);
		expect(wsRow?.id).toBe(wsUuid);
		expect(otherWsUuid).not.toBe(wsUuid);
	});
});
