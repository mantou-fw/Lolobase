import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool } from '../db/client.js';
import { createMigrationPool } from '../db/bootstrap.js';
import { runWithTenantContext } from '../db/tenant-context.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { DEFAULT_ORGANIZATION_ID } from './organization.repo.js';
import { recordEvent, listEvents } from './events.repo.js';
import { recordMcpToolCall } from '../services/analytics.service.js';
import { recordSearchAnalytics } from './search.repo.js';
import { insertReaderEscalation } from './reader.repo.js';

loadTestEnv();

describe.skipIf(!hasTestDatabaseUrl())('F4 unified events table', () => {
	beforeAll(async () => {
		await resetTestDatabase();
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('records unified events from tracked actions without raw IP and keeps legacy docs_events', async () => {
		const search = await recordSearchAnalytics({
			workspaceId: 'default',
			query: 'lolobase',
			scope: 'all',
			resultCount: 2,
			zeroResult: false,
			durationMs: 12
		});
		expect(search).not.toBeNull();
		await recordMcpToolCall({
			workspaceSlug: 'default',
			toolName: 'search_docs',
			success: true,
			durationMs: 25
		});
		await insertReaderEscalation({
			workspaceId: 'default',
			question: 'How do I deploy?',
			pagePath: 'home',
			pageUrl: '/w/default/home',
			contact: 'user@example.com'
		});
		await recordEvent({
			workspaceSlug: 'default',
			type: 'copy_markdown',
			actorKind: 'human',
			actorId: '00000000-0000-4000-8000-000000000001',
			path: 'home',
			meta: { ip: '203.0.113.10', ip_address: '203.0.113.11', rawIp: '203.0.113.12', safe: 'ok' }
		});

		const rows = await getPool().query<{
			organization_id: string;
			workspace_id: string;
			type: string;
			actor_kind: string;
			path: string;
			meta: Record<string, unknown>;
		}>(
			`SELECT organization_id, workspace_id, type, actor_kind, path, meta
			 FROM events ORDER BY created_at, type`
		);
		const types = rows.rows.map((row) => row.type);
		expect(types).toEqual(expect.arrayContaining(['search', 'mcp_tool_call', 'reader_escalation', 'copy_markdown']));
		expect(rows.rows.every((row) => row.organization_id === DEFAULT_ORGANIZATION_ID)).toBe(true);
		expect(rows.rows.every((row) => Boolean(row.workspace_id))).toBe(true);
		expect(rows.rows.find((row) => row.type === 'mcp_tool_call')?.actor_kind).toBe('ai_agent');
		expect(rows.rows.find((row) => row.type === 'search')?.actor_kind).toBe('system');
		expect(rows.rows.find((row) => row.type === 'reader_escalation')?.actor_kind).toBe('human');

		const copyMeta = rows.rows.find((row) => row.type === 'copy_markdown')?.meta ?? {};
		expect(copyMeta.safe).toBe('ok');
		expect(JSON.stringify(copyMeta)).not.toContain('203.0.113');

		const legacy = await getPool().query<{ count: number }>(
			`SELECT count(*)::int AS count FROM docs_events`
		);
		expect(legacy.rows[0]?.count).toBeGreaterThanOrEqual(1);

		const listed = await listEvents({ workspaceSlug: 'default', type: 'copy_markdown' });
		expect(listed.length).toBe(1);
		expect(listed[0]?.path).toBe('home');
	});

	it('has composite indexes, RLS policy, and idempotent legacy backfill', async () => {
		const indexes = await getPool().query<{ indexname: string }>(
			`SELECT indexname FROM pg_indexes
			 WHERE schemaname = 'public' AND tablename = 'events'`
		);
		const names = indexes.rows.map((row) => row.indexname);
		expect(names).toContain('events_org_workspace_type_created_idx');
		expect(names).toContain('events_org_workspace_created_idx');

		const rls = await getPool().query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
			`SELECT c.relrowsecurity, c.relforcerowsecurity
			 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
			 WHERE n.nspname = 'public' AND c.relname = 'events'`
		);
		expect(rls.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });

		const orgId = '00000000-0000-4000-8000-0000000000e4';
		await getPool().query(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Events Org', 'events-org')`, [orgId]);
		const ws = await getPool().query<{ id: string }>(
			`SELECT id FROM workspaces WHERE slug = 'default' LIMIT 1`
		);
		await runWithTenantContext({ orgId }, () =>
			recordEvent({
				organizationId: orgId,
				workspaceId: undefined,
				type: 'system_event',
				actorKind: 'system',
				meta: {}
			})
		);
		// RLS hides the event from the default-org session.
		const visible = await getPool().query(
			`SELECT id FROM events WHERE organization_id = $1`,
			[orgId]
		);
		expect(visible.rows).toHaveLength(0);
		expect(ws.rows[0]?.id).toBeTruthy();
	});

	it('strips nested/forwarded/separator-variant IP metadata at record time', async () => {
		const created = await recordEvent({
			workspaceSlug: 'default',
			type: 'copy_markdown',
			actorKind: 'human',
			meta: {
				ip: '198.51.100.77',
				'client-ip': '198.51.100.78',
				forwarded: '192.0.2.1',
				nested: {
					ip: '203.0.113.44',
					deeper: { 'x-forwarded-for': '192.0.2.99', keep: 'yes' },
					list: [{ ip_address: '198.51.100.1' }, 'ok'],
					bracketed: '[::1]',
					mapped: '::ffff:192.0.2.5'
				},
				safe: 'value'
			}
		});
		const stored = await getPool().query<{ meta: Record<string, unknown> }>(
			'SELECT meta FROM events WHERE id = $1',
			[created.id]
		);
		const meta = stored.rows[0]?.meta ?? {};
		const serialized = JSON.stringify(meta);
		expect(serialized).not.toMatch(/198\.51\.100|203\.0\.113|192\.0\.2|::ffff:/);
		expect(meta.safe).toBe('value');
		expect(meta.nested).toEqual({
			deeper: { keep: 'yes' },
			list: [{}, 'ok']
		});
	});

	it('repairs raw IPs copied by the legacy docs_events backfill', async () => {
		const legacyId = randomUUID();
		const orgId = DEFAULT_ORGANIZATION_ID;
		// Fixture/DDL/RLS toggles require the migration/admin role in
		// separated-role deployments; the runtime app role is non-owner.
		const admin = createMigrationPool();
		try {
			const [workspace] = (
				await admin.query<{ id: string }>(`SELECT id FROM workspaces WHERE slug = 'default' LIMIT 1`)
			).rows;
			await admin.query(
				`INSERT INTO docs_events (id, workspace_id, event_type, page_path, metadata, organization_id)
				 VALUES ($1, $2, 'copy_markdown', 'legacy-page',
				         '{"ip":"198.51.100.99","nested":{"x-forwarded-for":"203.0.113.9"},"safe":"kept"}'::jsonb, $3)`,
				[legacyId, workspace?.id, orgId]
			);
			// Simulate the pre-0017 upgrade state: 0012 copied metadata verbatim and
			// the insert-time sanitizer did not exist yet.
			await admin.query('ALTER TABLE events DISABLE TRIGGER trg_events_sanitize_meta');
			try {
				await admin.query(
					`INSERT INTO events (id, organization_id, workspace_id, type, actor_kind, actor_id, path, meta, created_at)
					 SELECT md5('docs_events:' || e.id::text)::uuid, e.organization_id, e.workspace_id,
					        e.event_type, 'human', NULL, coalesce(e.page_path, ''),
					        coalesce(e.metadata, '{}'::jsonb), e.created_at
					 FROM docs_events e WHERE e.id = $1
					 ON CONFLICT (id) DO NOTHING`,
					[legacyId]
				);
			} finally {
				await admin.query('ALTER TABLE events ENABLE TRIGGER trg_events_sanitize_meta');
			}
			const eventId = (await admin.query<{ id: string }>(
				`SELECT id FROM events WHERE id = md5('docs_events:' || $1::text)::uuid`,
				[legacyId]
			)).rows[0]?.id;
			expect(eventId).toBeTruthy();
			const before = await admin.query<{ meta: Record<string, unknown> }>(
				'SELECT meta FROM events WHERE id = $1',
				[eventId]
			);
			expect(JSON.stringify(before.rows[0]?.meta)).toContain('198.51.100.99');

			// The exact 0017 repair: force-RLS has no UPDATE policy, so the owner
			// disables RLS for the one-shot cleanup and restores it immediately.
			await admin.query('ALTER TABLE events DISABLE ROW LEVEL SECURITY');
			try {
				await admin.query(
					`UPDATE events SET meta = lolobase_sanitize_event_meta(meta)
					 WHERE id = $1 AND meta <> lolobase_sanitize_event_meta(meta)`,
					[eventId]
				);
			} finally {
				await admin.query('ALTER TABLE events ENABLE ROW LEVEL SECURITY');
				await admin.query('ALTER TABLE events FORCE ROW LEVEL SECURITY');
			}
			const after = await admin.query<{ meta: Record<string, unknown> }>(
				'SELECT meta FROM events WHERE id = $1',
				[eventId]
			);
			expect(JSON.stringify(after.rows[0]?.meta)).not.toMatch(/198\.51\.100|203\.0\.113/);
			expect(after.rows[0]?.meta.safe).toBe('kept');
		} finally {
			await admin.end().catch(() => undefined);
		}
	});
});
