import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
	assertDatabaseTargetAllowed,
	databaseNameFromUrl,
	migrateSurrealToPg,
	parseArgs,
	stableUuid
} from '../../../../scripts/migrate-surreal-to-pg.js';
import { getAuthPool, getPool } from './client.js';
import { isValidUuid } from './record-id.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from './test-helpers.js';

loadTestEnv();

const FIXTURE_PATH = path.resolve('scripts/fixtures/surreal-backup.sample.json');

function workspaceRecord(slug: string, oldId = `workspace:${slug}`) {
	return {
		id: oldId,
		slug,
		name: `Workspace ${slug}`,
		description: '',
		icon: '??',
		homePath: 'home',
		showDraftsInSidebar: true,
		requireApprovalForEdits: false,
		isDefault: false
	};
}

function pageRecord(workspaceId: string, id: string, slug: string, content: string) {
	return {
		id,
		workspaceId,
		path: slug,
		title: `Page ${slug}`,
		description: '',
		icon: '',
		content,
		tags: [],
		publishState: 'published',
		isPinned: false,
		isLocked: false,
		outboundTargets: [] as string[],
		createdAt: '2026-12-22T00:00:00.000Z',
		updatedAt: '2026-12-22T00:00:00.000Z'
	};
}

function minimalBackup(slug: string, extras: Record<string, unknown> = {}) {
	return {
		workspaceSlug: slug,
		workspaces: [workspaceRecord(slug)],
		pages: [pageRecord(slug, `page:${slug}-home`, 'home', `# ${slug}`)],
		...extras
	};
}

describe.skipIf(!hasTestDatabaseUrl())('QA batch A: migration safety and reconciliation', () => {
	beforeEach(async () => {
		await resetTestDatabase();
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('M-10 programmatic migration API refuses non-test database targets by default', async () => {
		await expect(
			migrateSurrealToPg({
				input: minimalBackup('guard-test'),
				databaseUrl: 'postgresql://lolobase:secret@127.0.0.1:5432/lolobase_prod'
			})
		).rejects.toThrow(/Refusing to migrate into non-test database/);
	});

	it('validates deterministic v4 UUIDs and the documented CLI syntax', () => {
		const id = stableUuid('qa-stable-key');
		expect(id).toBe(stableUuid('qa-stable-key'));
		expect(isValidUuid(id)).toBe(true);
		expect(id[14]).toBe('4');

		expect(() => parseArgs(['--unknown-flag'])).toThrow(/Unknown or unexpected argument/);
		expect(() => parseArgs(['--input'])).toThrow(/requires a value/);
		expect(() => parseArgs(['--input', 'backup.json', 'extra.json'])).toThrow(
			/Unknown or unexpected argument/
		);
		const parsed = parseArgs([
			'--input',
			'backup.json',
			'--dry-run',
			'--report',
			'out.json',
			'--sample-size',
			'10'
		]);
		expect(parsed).toMatchObject({
			inputPath: 'backup.json',
			reportPath: 'out.json',
			dryRun: true,
			yes: false,
			allowNonTestDb: false,
			sampleSize: 10
		});

		expect(databaseNameFromUrl('postgres://u:p@localhost:5432/lolobase_test')).toBe(
			'lolobase_test'
		);
		expect(() =>
			assertDatabaseTargetAllowed(
				'postgres://u:p@localhost:5432/lolobase_prod',
				{ allowNonTestDb: false, yes: true },
				'flag'
			)
		).toThrow(/non-test database/);
		expect(() =>
			assertDatabaseTargetAllowed(
				'postgres://u:p@localhost:5432/lolobase_prod',
				{ allowNonTestDb: true, yes: false },
				'flag'
			)
		).toThrow(/non-test database/);
		expect(() =>
			assertDatabaseTargetAllowed(
				'postgres://u:p@localhost:5432/lolobase_prod',
				{ allowNonTestDb: true, yes: true },
				'dotenv'
			)
		).toThrow(/from \.env/);
		expect(() =>
			assertDatabaseTargetAllowed(
				'postgres://u:p@localhost:5432/lolobase_prod',
				{ allowNonTestDb: true, yes: true },
				'flag'
			)
		).not.toThrow();
	});

	it('H-02: reruns records without legacy ids without duplicating approvals, drawings, notes, boards, or tasks', async () => {
		const slug = 'qa-no-id';
		const backup = {
			workspaceSlug: slug,
			workspaces: [workspaceRecord(slug)],
			pages: [pageRecord(slug, 'page:no-id-home', 'home', '# No ID Home')],
			approvals: [
				{
					workspaceId: slug,
					pageId: 'page:no-id-home',
					pagePath: 'home',
					baseVersionNumber: 1,
					proposedTitle: 'No-ID Proposal',
					proposedContent: 'Proposed body',
					proposedTags: ['review'],
					status: 'pending',
					authorName: 'Tester',
					createdAt: '2026-12-22T00:00:00.000Z'
				}
			],
			drawings: [
				{
					workspaceId: slug,
					title: 'No-ID Drawing',
					description: 'Canvas without ID',
					canvasData: { type: 'excalidraw', elements: [{ id: 'r1' }] },
					createdAt: '2026-12-22T00:00:00.000Z',
					updatedAt: '2026-12-22T00:00:00.000Z'
				}
			],
			notes: [
				{
					workspaceId: slug,
					title: 'No-ID Note',
					content: 'Stable note content',
					tags: ['qa'],
					linkedPagePath: 'home',
					createdAt: '2026-12-22T00:00:00.000Z',
					updatedAt: '2026-12-22T00:00:00.000Z'
				}
			],
			kanbanBoards: [
				{
					workspaceId: slug,
					title: 'No-ID Board',
					columns: [{ id: 'todo', title: 'Todo' }]
				},
				{
					id: 'kanban_board:no-id-ref',
					workspaceId: slug,
					title: 'Referenced Board',
					columns: [{ id: 'todo', title: 'Todo' }]
				}
			],
			kanbanTasks: [
				{
					workspaceId: slug,
					boardId: 'kanban_board:no-id-ref',
					columnId: 'todo',
					position: 1000,
					title: 'No-ID Task',
					createdAt: '2026-12-22T00:00:00.000Z',
					updatedAt: '2026-12-22T00:00:00.000Z'
				}
			]
		};

		const first = await migrateSurrealToPg({ input: backup, databaseUrl: process.env.MIGRATION_DATABASE_URL?.trim() || process.env.DATABASE_URL });
		const second = await migrateSurrealToPg({ input: backup, databaseUrl: process.env.MIGRATION_DATABASE_URL?.trim() || process.env.DATABASE_URL });
		expect(second.tableCounts).toEqual(first.tableCounts);
		expect(second.workspaceCounts).toEqual(first.workspaceCounts);
		expect(second.mappedIdCount).toBe(first.mappedIdCount);

		const ws = await getPool().query<{ id: string }>(
			'SELECT id FROM workspaces WHERE slug = $1',
			[slug]
		);
		const wsId = ws.rows[0]?.id;
		expect(wsId).toBeTruthy();
		const counts = await getPool().query<{
			approvals: number;
			drawings: number;
			notes: number;
			boards: number;
			tasks: number;
		}>(
			`SELECT
				(SELECT count(*)::int FROM approvals WHERE workspace_id = $1) AS approvals,
				(SELECT count(*)::int FROM drawings WHERE workspace_id = $1) AS drawings,
				(SELECT count(*)::int FROM notes WHERE workspace_id = $1) AS notes,
				(SELECT count(*)::int FROM kanban_boards WHERE workspace_id = $1) AS boards,
				(SELECT count(*)::int FROM kanban_tasks WHERE workspace_id = $1) AS tasks`,
			[wsId]
		);
		expect(counts.rows[0]).toEqual({ approvals: 1, drawings: 1, notes: 1, boards: 2, tasks: 1 });
	});

	it('M-03: dry-run validates and reports inside a rolled-back transaction without persisting rows', async () => {
		const slug = 'qa-dry-run';
		const backup = minimalBackup(slug);
		const report = await migrateSurrealToPg({
			input: backup,
			databaseUrl: process.env.MIGRATION_DATABASE_URL?.trim() || process.env.DATABASE_URL,
			dryRun: true
		});
		expect(report.dryRun).toBe(true);
		expect(report.workspaceSlugs).toEqual([slug]);
		expect(report.pageChecksums).toHaveLength(1);
		expect(report.pageChecksums[0]).toMatchObject({ slug: 'home', matches: true });
		expect(report.checksumMismatches).toBe(0);
		expect(report.workspaceCounts[0]?.counts.pages).toBe(1);

		const persisted = await getPool().query<{ count: number }>(
			'SELECT count(*)::int AS count FROM workspaces WHERE slug = $1',
			[slug]
		);
		expect(persisted.rows[0]?.count).toBe(0);
		const persistedPages = await getPool().query<{ count: number }>(
			`SELECT count(*)::int AS count FROM pages p
			 JOIN workspaces w ON w.id = p.workspace_id WHERE w.slug = $1`,
			[slug]
		);
		expect(persistedPages.rows[0]?.count).toBe(0);
	});

	it('M-04: reports per-workspace imported counts, full checksum matches, and zero anomalies for clean data', async () => {
		const slug = 'qa-clean';
		const backup = minimalBackup(slug, {
			pages: [
				{
					...pageRecord(slug, 'page:clean-home', 'home', '# Clean Home\n\n[[guide]]'),
					outboundTargets: ['guide']
				},
				{
					...pageRecord(slug, 'page:clean-guide', 'guide', '# Clean Guide\n\n[[home]]'),
					outboundTargets: ['home']
				}
			]
		});
		const report = await migrateSurrealToPg({
			input: backup,
			databaseUrl: process.env.MIGRATION_DATABASE_URL?.trim() || process.env.DATABASE_URL
		});
		expect(report.brokenLinkCount).toBe(0);
		expect(report.brokenLinks).toEqual([]);
		expect(report.orphanPageCount).toBe(0);
		expect(report.orphanPages).toEqual([]);
		expect(report.checksumMismatches).toBe(0);
		expect(report.pageChecksums).toHaveLength(2);
		expect(report.pageChecksums.every((item) => item.matches && item.sourceChecksum === item.targetChecksum)).toBe(true);

		const workspaceEntry = report.workspaceCounts.find((item) => item.workspaceSlug === slug);
		expect(workspaceEntry?.counts.pages).toBe(2);
		expect(workspaceEntry?.counts.page_links).toBe(2);
		expect(report.workspaceCounts.some((item) => item.workspaceSlug === 'default')).toBe(false);
		// Seed rows remain in DB counts but are not attributed to the imported workspace.
		expect(report.tableCounts.pages).toBeGreaterThan(workspaceEntry!.counts.pages);
	});

	it('M-05: scopes ids by workspace and updates comment parents with workspace_id', async () => {
		const backup = {
			workspaceSlug: 'ws-a',
			workspaces: [workspaceRecord('ws-a'), workspaceRecord('ws-b')],
			pages: [
				pageRecord('workspace:ws-a', 'page:same', 'home', '# A Home'),
				pageRecord('workspace:ws-b', 'page:same', 'home', '# B Home')
			],
			versions: [
				{
					id: 'version:same',
					workspaceId: 'workspace:ws-a',
					pageId: 'page:same',
					versionNumber: 1,
					action: 'created',
					path: 'home',
					title: 'A',
					content: '# A Home',
					createdAt: '2026-12-22T00:00:00.000Z'
				},
				{
					id: 'version:same',
					workspaceId: 'workspace:ws-b',
					pageId: 'page:same',
					versionNumber: 1,
					action: 'created',
					path: 'home',
					title: 'B',
					content: '# B Home',
					createdAt: '2026-12-22T00:00:00.000Z'
				}
			],
			comments: [
				{
					id: 'comment:root',
					workspaceId: 'workspace:ws-a',
					pageId: 'page:same',
					body: 'A root',
					createdAt: '2026-12-22T00:00:00.000Z'
				},
				{
					id: 'comment:reply',
					workspaceId: 'workspace:ws-a',
					pageId: 'page:same',
					parentId: 'comment:root',
					body: 'A reply',
					createdAt: '2026-12-22T00:01:00.000Z'
				},
				{
					id: 'comment:root',
					workspaceId: 'workspace:ws-b',
					pageId: 'page:same',
					body: 'B root',
					createdAt: '2026-12-22T00:00:00.000Z'
				},
				{
					id: 'comment:reply',
					workspaceId: 'workspace:ws-b',
					pageId: 'page:same',
					parentId: 'comment:root',
					body: 'B reply',
					createdAt: '2026-12-22T00:01:00.000Z'
				}
			]
		};

		await migrateSurrealToPg({ input: backup, databaseUrl: process.env.MIGRATION_DATABASE_URL?.trim() || process.env.DATABASE_URL });
		const pool = getPool();
		const workspaces = await pool.query<{ id: string; slug: string }>(
			`SELECT id, slug FROM workspaces WHERE slug IN ('ws-a','ws-b') ORDER BY slug`
		);
		expect(workspaces.rows.map((row) => row.slug)).toEqual(['ws-a', 'ws-b']);
		const wsIds = new Map(workspaces.rows.map((row) => [row.slug, row.id]));

		for (const slug of ['ws-a', 'ws-b']) {
			const wsId = wsIds.get(slug)!;
			const pages = await pool.query<{ id: string }>(
				'SELECT id FROM pages WHERE workspace_id = $1',
				[wsId]
			);
			expect(pages.rows).toHaveLength(1);
			expect(isValidUuid(pages.rows[0]?.id)).toBe(true);
			const versions = await pool.query<{ id: string }>(
				'SELECT id FROM page_versions WHERE workspace_id = $1',
				[wsId]
			);
			expect(versions.rows).toHaveLength(1);
			const comments = await pool.query<{
				id: string;
				parent_id: string | null;
				body: string;
			}>(
				`SELECT id, parent_id, body FROM comments WHERE workspace_id = $1 ORDER BY created_at`,
				[wsId]
			);
			expect(comments.rows).toHaveLength(2);
			expect(comments.rows[0]?.parent_id).toBeNull();
			expect(comments.rows[1]?.parent_id).toBe(comments.rows[0]?.id);
		}
		const allPageIds = await pool.query<{ id: string }>(
			`SELECT p.id FROM pages p JOIN workspaces w ON w.id = p.workspace_id
			 WHERE w.slug IN ('ws-a','ws-b')`
		);
		expect(new Set(allPageIds.rows.map((row) => row.id)).size).toBe(2);
	});

	it('M-05: rejects child references whose explicit workspace mismatches the parent workspace and rolls back', async () => {
		const backup = {
			workspaceSlug: 'ws-a',
			workspaces: [workspaceRecord('ws-a'), workspaceRecord('ws-b')],
			pages: [pageRecord('workspace:ws-a', 'page:only-a', 'home', '# A')],
			notes: [
				{
					workspaceId: 'workspace:ws-b',
					title: 'Mismatched Note',
					content: 'Must fail',
					linkedPageId: 'page:only-a'
				}
			]
		};
		await expect(
			migrateSurrealToPg({ input: backup, databaseUrl: process.env.MIGRATION_DATABASE_URL?.trim() || process.env.DATABASE_URL })
		).rejects.toThrow(/does not match referenced page workspace/);

		const remaining = await getPool().query<{ count: number }>(
			`SELECT count(*)::int AS count FROM workspaces WHERE slug IN ('ws-a','ws-b')`
		);
		expect(remaining.rows[0]?.count).toBe(0);
	});

	it('M-08: preserves an existing user password_hash when rerunning migration', async () => {
		const slug = 'qa-password';
		const backup = minimalBackup(slug, {
			users: [
				{
					id: 'user:password-user',
					workspaceId: slug,
					email: 'password-user@example.com',
					name: 'Password User',
					role: 'editor',
					passwordHash: 'scrypt$original$hash',
					avatarColor: '#0ea5e9'
				}
			]
		});
		await migrateSurrealToPg({ input: backup, databaseUrl: process.env.MIGRATION_DATABASE_URL?.trim() || process.env.DATABASE_URL });
		const user = await getAuthPool().query<{ id: string; password_hash: string }>(
			`SELECT id, password_hash FROM users WHERE email = 'password-user@example.com'`
		);
		expect(user.rows[0]?.password_hash).toBe('scrypt$original$hash');
		const userId = user.rows[0]!.id;
		const changedHash = 'scrypt$existing$password$must$stay';
		await getAuthPool().query('UPDATE users SET password_hash = $1 WHERE id = $2', [
			changedHash,
			userId
		]);

		await migrateSurrealToPg({ input: backup, databaseUrl: process.env.MIGRATION_DATABASE_URL?.trim() || process.env.DATABASE_URL });
		const afterRerun = await getAuthPool().query<{ password_hash: string }>(
			'SELECT password_hash FROM users WHERE id = $1',
			[userId]
		);
		expect(afterRerun.rows[0]?.password_hash).toBe(changedHash);
	});

	it('M-04: rolls back all writes when report writing fails and rejects malformed input', async () => {
		const slug = 'qa-report-fail';
		const tempDir = await mkdtemp(path.join(os.tmpdir(), 'lolobase-migrate-'));
		const missingParentReport = path.join(tempDir, 'missing-dir', 'report.json');
		await expect(
			migrateSurrealToPg({
				input: minimalBackup(slug),
				databaseUrl: process.env.MIGRATION_DATABASE_URL?.trim() || process.env.DATABASE_URL,
				reportPath: missingParentReport
			})
		).rejects.toThrow();
		const rolledBack = await getPool().query<{ count: number }>(
			'SELECT count(*)::int AS count FROM workspaces WHERE slug = $1',
			[slug]
		);
		expect(rolledBack.rows[0]?.count).toBe(0);

		const malformedPath = path.join(tempDir, 'malformed.json');
		await writeFile(malformedPath, '{ not valid json', 'utf8');
		await expect(
			migrateSurrealToPg({ inputPath: malformedPath, databaseUrl: process.env.MIGRATION_DATABASE_URL?.trim() || process.env.DATABASE_URL })
		).rejects.toThrow();
		const workspaces = await getPool().query<{ count: number }>(
			'SELECT count(*)::int AS count FROM workspaces'
		);
		expect(workspaces.rows[0]?.count).toBe(1);
	});

	it('writes the report file before committing a successful migration', async () => {
		const slug = 'qa-report-ok';
		const tempDir = await mkdtemp(path.join(os.tmpdir(), 'lolobase-migrate-ok-'));
		const reportPath = path.join(tempDir, 'report.json');
		const report = await migrateSurrealToPg({
			input: minimalBackup(slug),
			databaseUrl: process.env.MIGRATION_DATABASE_URL?.trim() || process.env.DATABASE_URL,
			reportPath
		});
		const written = JSON.parse(await (await import('node:fs/promises')).readFile(reportPath, 'utf8'));
		expect(written).toEqual(report);
		expect(report.workspaceSlugs).toEqual([slug]);
	});
});
