import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RbacRole } from '../../domain/rbac/rbac.types.js';
import { SYSTEM_ROLE_SEEDS, hasPermission } from '../../domain/rbac/rbac.policy.js';
import { closeTestDatabase, hasTestDatabaseUrl, loadTestEnv, resetTestDatabase } from '../db/test-helpers.js';
import { getPool } from '../db/client.js';
import { insertWorkspace } from '../repositories/workspace.repo.js';
import { insertReaderEscalation } from '../repositories/reader.repo.js';
import { recordSearchAnalytics } from '../repositories/search.repo.js';
import { signupNativeUser } from '../repositories/user.repo.js';
import { handleMcpRpcMessage } from '../mcp/protocol.js';
import type { AuthenticatedMcpContext } from './mcp-token.service.js';
import {
	AnalyticsInputError,
	COPY_EVENT_MAX_PER_MINUTE,
	getDocsAnalyticsSummary,
	recordMcpToolCall,
	recordPageCopyEvent,
	resetAnalyticsRateLimitsForTests
} from './analytics.service.js';

let mockRequestEvent: Record<string, unknown> | null = null;
vi.mock('$app/server', () => ({
	getRequestEvent: () => mockRequestEvent
}));

loadTestEnv();

async function waitForMcpEventCount(target: number, timeoutMs = 2000) {
	const deadline = Date.now() + timeoutMs;
	let summary = await getDocsAnalyticsSummary('default');
	while (summary.mcpTools.total < target && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 20));
		summary = await getDocsAnalyticsSummary('default');
	}
	return summary;
}

function roleBySlug(slug: string): RbacRole {
	const seed = SYSTEM_ROLE_SEEDS.find((item) => item.slug === slug);
	if (!seed) throw new Error(`Missing role seed: ${slug}`);
	return seed as unknown as RbacRole;
}

const adminRole = roleBySlug('admin');
const viewerRole = roleBySlug('viewer');
const adminActor = {
	id: '00000000-0000-4000-8000-000000000001',
	name: 'Admin Actor',
	rbacRole: adminRole
};

describe.skipIf(!hasTestDatabaseUrl())('Phase 6B: Docs Analytics events and aggregation', () => {
	beforeAll(async () => {
		await resetTestDatabase();
	});

	it('records validated copy events with workspace isolation, page rules, and rate limits', async () => {
		await resetTestDatabase();
		resetAnalyticsRateLimitsForTests();
		await insertWorkspace({
			slug: 'analytics-other',
			name: 'Analytics Other',
			description: '',
			icon: '',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now: new Date().toISOString()
		});
		const first = await recordPageCopyEvent({ pagePath: 'home' }, adminActor, 'default');
		const second = await recordPageCopyEvent({ pagePath: 'home' }, adminActor, 'default');
		expect(first.recorded).toBe(true);
		expect(first.eventId).toBeTruthy();
		expect(second.recorded).toBe(true);
		const summary = await getDocsAnalyticsSummary('default');
		expect(summary.copyMarkdown.total).toBe(2);
		expect(summary.copyMarkdown.topPages).toEqual([
			expect.objectContaining({ pagePath: 'home', count: 2 })
		]);
		expect(summary.zeroResultQueries).toEqual([]);
		expect(summary.zeroResultQueriesTotal).toBe(0);
		expect(summary.readerEscalationsTotal).toBe(0);
		expect(summary.mcpTools).toMatchObject({ total: 0, errorCount: 0, tools: [] });
		expect((await getDocsAnalyticsSummary('analytics-other')).copyMarkdown.total).toBe(0);

		await expect(
			recordPageCopyEvent({ pagePath: '../escape' }, adminActor, 'default')
		).rejects.toBeInstanceOf(AnalyticsInputError);
		await expect(
			recordPageCopyEvent({ pagePath: 'missing/page' }, adminActor, 'default')
		).rejects.toBeInstanceOf(AnalyticsInputError);
		const deniedRole: RbacRole = {
			...viewerRole,
			pageRules: [
				{ match: 'exact', path: 'home', effect: 'deny', permissions: ['pages:read'] }
			]
		};
		await expect(
			recordPageCopyEvent(
				{ pagePath: 'home' },
				{ id: 'denied-user', name: 'Denied', rbacRole: deniedRole },
				'default'
			)
		).rejects.toBeInstanceOf(AnalyticsInputError);

		resetAnalyticsRateLimitsForTests();
		for (let index = 0; index < COPY_EVENT_MAX_PER_MINUTE; index += 1) {
			const result = await recordPageCopyEvent({ pagePath: 'home' }, adminActor, 'default');
			expect(result.recorded).toBe(true);
		}
		const limited = await recordPageCopyEvent({ pagePath: 'home' }, adminActor, 'default');
		expect(limited).toEqual({ recorded: false, reason: 'rate_limited' });
		expect((await getDocsAnalyticsSummary('default')).copyMarkdown.total).toBe(
			2 + COPY_EVENT_MAX_PER_MINUTE
		);
	});

	it('aggregates normalized top zero-result queries per workspace', async () => {
		await resetTestDatabase();
		resetAnalyticsRateLimitsForTests();
		await insertWorkspace({
			slug: 'analytics-other',
			name: 'Analytics Other',
			description: '',
			icon: '',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now: new Date().toISOString()
		});
		await recordSearchAnalytics({
			workspaceId: 'default',
			query: '  Missing   Page ',
			scope: 'all',
			resultCount: 0
		});
		await recordSearchAnalytics({
			workspaceId: 'default',
			query: 'missing page',
			scope: 'all',
			resultCount: 0
		});
		await recordSearchAnalytics({
			workspaceId: 'default',
			query: 'Other Gap',
			scope: 'all',
			resultCount: 0
		});
		await recordSearchAnalytics({
			workspaceId: 'default',
			query: 'Found Query',
			scope: 'all',
			resultCount: 3,
			zeroResult: false
		});
		await recordSearchAnalytics({
			workspaceId: 'default',
			query: '   ',
			scope: 'all',
			resultCount: 0
		});
		await recordSearchAnalytics({
			workspaceId: 'analytics-other',
			query: 'missing page',
			scope: 'all',
			resultCount: 0
		});
		await insertReaderEscalation({
			workspaceId: 'default',
			question: 'Default handoff'
		});
		await insertReaderEscalation({
			workspaceId: 'analytics-other',
			question: 'Other handoff'
		});

		const summary = await getDocsAnalyticsSummary('default');
		expect(summary.zeroResultQueries).toHaveLength(2);
		expect(summary.zeroResultQueriesTotal).toBe(2);
		expect(summary.readerEscalationsTotal).toBe(1);
		expect(summary.zeroResultQueries[0]).toMatchObject({ query: 'missing page', count: 2 });
		expect(summary.zeroResultQueries[1]).toMatchObject({ query: 'other gap', count: 1 });
		expect(summary.zeroResultQueries[0]!.lastSeen).toMatch(/^\d{4}-\d{2}-\d{2}T/);

		const other = await getDocsAnalyticsSummary('analytics-other');
		expect(other.zeroResultQueriesTotal).toBe(1);
		expect(other.readerEscalationsTotal).toBe(1);
		expect(other.zeroResultQueries).toEqual([
			expect.objectContaining({ query: 'missing page', count: 1 })
		]);
	});

	it('records MCP tool calls (success and failure) without secrets/arguments and isolates workspaces', async () => {
		await resetTestDatabase();
		resetAnalyticsRateLimitsForTests();
		await insertWorkspace({
			slug: 'analytics-other',
			name: 'Analytics Other',
			description: '',
			icon: '',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now: new Date().toISOString()
		});
		const ctx = {
			workspaceId: 'default',
			role: adminRole,
			token: {
				name: 'Analytics Token',
				scopes: ['mcp:read', 'pages:read', 'mcp:write', 'pages:write']
			},
			user: {
				id: '00000000-0000-4000-8000-000000000002',
				name: 'Admin User',
				role: 'admin'
			}
		} as unknown as AuthenticatedMcpContext;

		const success = await handleMcpRpcMessage(ctx, {
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: { name: 'list_tags', arguments: {} }
		});
		expect((success?.result as { isError?: boolean })?.isError).toBeUndefined();
		const failure = await handleMcpRpcMessage(ctx, {
			jsonrpc: '2.0',
			id: 2,
			method: 'tools/call',
			params: {
				name: 'get_page',
				arguments: { path: 'no-such-page-xyz', secretArg: 'SUPER_SECRET_ARG' }
			}
		});
		expect((failure?.result as { isError?: boolean })?.isError).toBe(true);
		const unknown = await handleMcpRpcMessage(ctx, {
			jsonrpc: '2.0',
			id: 3,
			method: 'tools/call',
			params: { name: 'unknown_tool', arguments: { secret: 'SUPER_SECRET_ARG' } }
		});
		expect((unknown?.result as { isError?: boolean })?.isError).toBe(true);

		const summary = await waitForMcpEventCount(3);
		expect(summary.mcpTools.total).toBe(3);
		expect(summary.mcpTools.errorCount).toBe(2);
		expect(summary.mcpTools.tools).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ toolName: 'list_tags', count: 1, errorCount: 0 }),
				expect.objectContaining({ toolName: 'get_page', count: 1, errorCount: 1 }),
				expect.objectContaining({ toolName: 'unknown_tool', count: 1, errorCount: 1 })
			])
		);
		const eventRows = await getPool().query<{ metadata: Record<string, unknown> }>(
			`SELECT metadata FROM docs_events
			 WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = $1)
			   AND event_type = $2`,
			['default', 'mcp_tool_call']
		);
		expect(eventRows.rows).toHaveLength(3);
		const metadataText = JSON.stringify(eventRows.rows.map((row) => row.metadata));
		expect(metadataText).not.toContain('SUPER_SECRET_ARG');
		expect(metadataText).not.toContain('no-such-page-xyz');
		expect(metadataText).toContain('list_tags');
		expect(metadataText).toContain('durationMs');
		expect((await getDocsAnalyticsSummary('analytics-other')).mcpTools.total).toBe(0);

		await expect(
			recordMcpToolCall({ workspaceSlug: 'default', toolName: '', success: true })
		).rejects.toBeInstanceOf(AnalyticsInputError);
		await expect(
			recordMcpToolCall({ workspaceSlug: 'default', toolName: 'bad tool name!', success: true })
		).rejects.toBeInstanceOf(AnalyticsInputError);
		await expect(
			recordMcpToolCall({ workspaceSlug: 'default', toolName: 'ok_tool', success: 'yes' })
		).rejects.toBeInstanceOf(AnalyticsInputError);
	});

	it('behaviorally rejects unauthenticated and viewer access to the /_analytics page guard', async () => {
		await resetTestDatabase();
		const originalPassphrase = process.env.WIKI_ADMIN_PASSPHRASE;
		process.env.WIKI_ADMIN_PASSPHRASE = '';
		try {
			const viewer = await signupNativeUser({
				email: 'analytics-viewer@example.com',
				name: 'Analytics Viewer',
				password: 'password123',
				role: 'viewer',
				avatarColor: '#0ea5e9'
			});
			const admin = await signupNativeUser({
				email: 'analytics-admin@example.com',
				name: 'Analytics Admin',
				password: 'password123',
				role: 'admin',
				avatarColor: '#6366f1'
			});
			const loadAnalytics = (
				await import('../../../routes/_analytics/+page.server.js')
			).load as unknown as (event: Record<string, unknown>) => Promise<unknown>;
			const statusFor = async (event: Record<string, unknown>) => {
				mockRequestEvent = event;
				try {
					await loadAnalytics(event);
					return 200;
				} catch (error) {
					return typeof (error as { status?: unknown })?.status === 'number'
						? (error as { status: number }).status
						: 500;
				} finally {
					mockRequestEvent = null;
				}
			};
			const makeEvent = (user: unknown) => ({
				url: new URL('http://localhost/_analytics'),
				locals: { user, role: null, workspaceSlug: null },
				cookies: { get: () => undefined }
			});
			expect(await statusFor(makeEvent(null))).toBe(401);
			expect(await statusFor(makeEvent(viewer.user))).toBe(403);
			expect(await statusFor(makeEvent(admin.user))).toBe(200);
		} finally {
			if (originalPassphrase === undefined) delete process.env.WIKI_ADMIN_PASSPHRASE;
			else process.env.WIKI_ADMIN_PASSPHRASE = originalPassphrase;
		}
	});

	it('guards the analytics admin surface with workspaces:manage', async () => {
		expect(hasPermission(adminRole, 'workspaces:manage')).toBe(true);
		expect(hasPermission(viewerRole, 'workspaces:manage')).toBe(false);
		const remoteSource = await readFile('src/lib/remote/analytics.remote.ts', 'utf8');
		const guardCount = remoteSource.match(/assertPermission\('workspaces:manage'\)/g)?.length ?? 0;
		expect(guardCount).toBeGreaterThanOrEqual(3);
		const pageGuard = await readFile('src/routes/_analytics/+page.server.ts', 'utf8');
		expect(pageGuard).toContain("assertPermission('workspaces:manage')");
		const pageSource = await readFile('src/routes/_analytics/+page.svelte', 'utf8');
		const navSource = await readFile('src/lib/components/layout/admin-nav.ts', 'utf8');
		expect(pageSource).toContain('fetchAnalyticsSummary');
		expect(pageSource).toContain('zeroResultQueriesTotal');
		expect(pageSource).toContain('readerEscalationsTotal');
		expect(pageSource).toContain('Top 20 tools');
		expect(navSource).toContain("requiredPermission: 'workspaces:manage'");
		expect(navSource).toContain("href: '/_analytics'");
	});

	afterAll(async () => {
		await closeTestDatabase();
	});
});
