import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateSurrealToPg } from '../../../../scripts/migrate-surreal-to-pg.js';
import { getPool } from './client.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from './test-helpers.js';

loadTestEnv();

const FIXTURE_PATH = path.resolve('scripts/fixtures/surreal-backup.sample.json');

describe.skipIf(!hasTestDatabaseUrl())('migrate-surreal-to-pg script', () => {
	let fixture: {
		pages: Array<{ path: string; content: string }>;
		[key: string]: unknown;
	};
	let firstReport: Awaited<ReturnType<typeof migrateSurrealToPg>>;

	beforeAll(async () => {
		await resetTestDatabase();
		fixture = JSON.parse(await readFile(FIXTURE_PATH, 'utf8'));
		firstReport = await migrateSurrealToPg({
			input: fixture,
			databaseUrl: process.env.DATABASE_URL,
			sampleSize: 10
		});
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('imports a SurrealDB backup in dependency order and produces a reconciliation report', async () => {
		expect(firstReport.workspaceSlugs).toContain('migration-fixture');
		expect(firstReport.mappedIdCount).toBeGreaterThan(10);
		expect(Object.keys(firstReport.tableCounts)).toHaveLength(23);
		expect(firstReport.orphanLinks).toBe(1);

		expect(firstReport.pageChecksums).toHaveLength(2);
		for (const sourcePage of fixture.pages) {
			const sampled = firstReport.pageChecksums.find((item) => item.slug === sourcePage.path);
			expect(sampled).toBeDefined();
			expect(sampled!.checksum).toBe(
				createHash('sha256').update(sourcePage.content, 'utf8').digest('hex')
			);
			expect(sampled!.bytes).toBe(Buffer.byteLength(sourcePage.content, 'utf8'));
		}

		const pool = getPool();
		const ws = await pool.query<{ id: string }>(
			`SELECT id FROM workspaces WHERE slug = 'migration-fixture'`
		);
		const wsId = ws.rows[0]?.id;
		expect(wsId).toBeTruthy();

		const role = await pool.query<{ id: string }>(
			`SELECT id FROM roles WHERE slug = 'fixture-role'`
		);
		expect(role.rows[0]?.id).toBeTruthy();

		const user = await pool.query<{ id: string }>(
			`SELECT id FROM users WHERE email = 'fixture-user@example.com'`
		);
		const userId = user.rows[0]?.id;
		expect(userId).toBeTruthy();

		const member = await pool.query<{ role_id: string }>(
			`SELECT role_id FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
			[wsId, userId]
		);
		expect(member.rows[0]?.role_id).toBe(role.rows[0]?.id);

		const folder = await pool.query<{ count: number }>(
			`SELECT count(*)::int AS count FROM folders WHERE workspace_id = $1 AND path = 'guides'`,
			[wsId]
		);
		expect(folder.rows[0]?.count).toBe(1);

		const pages = await pool.query<{ id: string; slug: string }>(
			`SELECT id, slug FROM pages WHERE workspace_id = $1 ORDER BY slug`,
			[wsId]
		);
		expect(pages.rows.map((row) => row.slug)).toEqual(['guide', 'home']);
		const pageIdBySlug = new Map(pages.rows.map((row) => [row.slug, row.id]));
		const homeId = pageIdBySlug.get('home')!;
		const guideId = pageIdBySlug.get('guide')!;

		const versions = await pool.query<{ count: number }>(
			`SELECT count(*)::int AS count FROM page_versions WHERE workspace_id = $1`,
			[wsId]
		);
		expect(versions.rows[0]?.count).toBe(3);

		const links = await pool.query<{
			source_page_id: string;
			target_page_id: string | null;
			target_slug: string;
		}>(
			`SELECT source_page_id, target_page_id, target_slug FROM page_links
			 WHERE workspace_id = $1 ORDER BY target_slug`,
			[wsId]
		);
		expect(links.rows).toHaveLength(3);
		const brokenLink = links.rows.find((row) => row.target_slug === 'missing/page');
		expect(brokenLink).toMatchObject({ source_page_id: homeId, target_page_id: null });
		expect(
			links.rows.find((row) => row.source_page_id === homeId && row.target_slug === 'guide')
				?.target_page_id
		).toBe(guideId);

		const tags = await pool.query<{ count: number }>(
			`SELECT count(*)::int AS count FROM tags WHERE workspace_id = $1`,
			[wsId]
		);
		expect(tags.rows[0]?.count).toBe(3);

		const comments = await pool.query<{
			id: string;
			parent_id: string | null;
			page_id: string;
		}>(
			`SELECT id, parent_id, page_id FROM comments WHERE workspace_id = $1 ORDER BY created_at`,
			[wsId]
		);
		expect(comments.rows).toHaveLength(2);
		expect(comments.rows[0]).toMatchObject({ page_id: homeId, parent_id: null });
		expect(comments.rows[1]).toMatchObject({
			page_id: homeId,
			parent_id: comments.rows[0].id
		});

		const approvals = await pool.query<{ page_id: string; page_slug: string }>(
			`SELECT page_id, page_slug FROM approvals WHERE workspace_id = $1`,
			[wsId]
		);
		expect(approvals.rows[0]).toEqual({ page_id: homeId, page_slug: 'home' });

		const assets = await pool.query<{ count: number }>(
			`SELECT count(*)::int AS count FROM assets WHERE workspace_id = $1`,
			[wsId]
		);
		expect(assets.rows[0]?.count).toBe(1);

		const drawings = await pool.query<{
			canvas_data: { elements?: unknown[]; type?: string };
			element_count: number;
		}>(
			`SELECT canvas_data, element_count FROM drawings WHERE workspace_id = $1`,
			[wsId]
		);
		expect(drawings.rows[0]?.canvas_data.type).toBe('excalidraw');
		expect(drawings.rows[0]?.canvas_data.elements).toHaveLength(1);
		expect(drawings.rows[0]?.element_count).toBe(1);

		const notes = await pool.query<{ id: string; linked_page_id: string }>(
			`SELECT id, linked_page_id FROM notes WHERE workspace_id = $1`,
			[wsId]
		);
		expect(notes.rows[0]?.linked_page_id).toBe(guideId);

		const boards = await pool.query<{ id: string }>(
			`SELECT id FROM kanban_boards WHERE workspace_id = $1`,
			[wsId]
		);
		expect(boards.rows).toHaveLength(1);
		const boardId = boards.rows[0].id;
		const columns = await pool.query<{ key: string }>(
			`SELECT key FROM kanban_columns WHERE board_id = $1 ORDER BY position`,
			[boardId]
		);
		expect(columns.rows.map((row) => row.key)).toEqual(['todo', 'doing']);
		const tasks = await pool.query<{
			id: string;
			column_key: string;
			linked_page_id: string | null;
			linked_note_id: string | null;
		}>(
			`SELECT t.id, c.key AS column_key, t.linked_page_id, t.linked_note_id
			 FROM kanban_tasks t
			 JOIN kanban_columns c ON c.id = t.column_id
			 WHERE t.workspace_id = $1 ORDER BY t.created_at`,
			[wsId]
		);
		expect(tasks.rows).toHaveLength(2);
		expect(tasks.rows[0]).toMatchObject({
			column_key: 'todo',
			linked_page_id: guideId,
			linked_note_id: notes.rows[0]?.id
		});
		expect(tasks.rows[1]?.column_key).toBe('doing');

		const tokens = await pool.query<{
			user_id: string;
			workspace_id: string;
			token_hash: string;
		}>(
			`SELECT user_id, workspace_id, token_hash FROM mcp_tokens WHERE workspace_id = $1`,
			[wsId]
		);
		expect(tokens.rows[0]).toMatchObject({
			user_id: userId,
			workspace_id: wsId
		});
		expect(tokens.rows[0]?.token_hash).toMatch(/^f1f1/);
	});

	it('is rerunnable without duplicating rows or changing the reconciliation report', async () => {
		const secondReport = await migrateSurrealToPg({
			input: fixture,
			databaseUrl: process.env.DATABASE_URL,
			sampleSize: 10
		});
		expect(secondReport.tableCounts).toEqual(firstReport.tableCounts);
		expect(secondReport.orphanLinks).toBe(firstReport.orphanLinks);
		expect(secondReport.mappedIdCount).toBe(firstReport.mappedIdCount);

		const checksumBySlug = (report: Awaited<ReturnType<typeof migrateSurrealToPg>>) =>
			Object.fromEntries(
				report.pageChecksums.map((item) => [item.slug, item.checksum])
			);
		expect(checksumBySlug(secondReport)).toEqual(checksumBySlug(firstReport));

		const ws = await getPool().query<{ id: string }>(
			`SELECT id FROM workspaces WHERE slug = 'migration-fixture'`
		);
		const wsId = ws.rows[0]?.id;
		const counts = await getPool().query<{ pages: number; links: number; tasks: number }>(
			`SELECT
				(SELECT count(*)::int FROM pages WHERE workspace_id = $1) AS pages,
				(SELECT count(*)::int FROM page_links WHERE workspace_id = $1) AS links,
				(SELECT count(*)::int FROM kanban_tasks WHERE workspace_id = $1) AS tasks`,
			[wsId]
		);
		expect(counts.rows[0]).toEqual({ pages: 2, links: 3, tasks: 2 });
	});
});
