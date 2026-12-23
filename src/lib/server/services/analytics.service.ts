import type { RbacRole } from '../../domain/rbac/rbac.types.js';
import { canAccessPage } from '../../domain/rbac/rbac.policy.js';
import { authenticatedReader, canRead } from '../../domain/page/page-access.js';
import { isValidPagePath, normalizePagePath } from '../../domain/page/page-path.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { SlidingWindowRateLimiter } from '../security/rate-limit.js';
import { findPageByPath } from '../repositories/page.repo.js';
import {
	countReaderEscalations,
	countTopZeroResultQueries,
	getCopyMarkdownStats,
	getMcpToolCallStats,
	insertDocsEvent,
	listTopZeroResultQueries,
	type CopyMarkdownPageStat,
	type McpToolStat,
	type ZeroResultQueryStat
} from '../repositories/analytics.repo.js';
import { recordEvent } from '../repositories/events.repo.js';

export class AnalyticsInputError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'AnalyticsInputError';
	}
}

export const COPY_EVENT_RATE_WINDOW_MS = 60_000;
export const COPY_EVENT_MAX_PER_MINUTE = 20;

const copyEventLimiter = new SlidingWindowRateLimiter({
	windowMs: COPY_EVENT_RATE_WINDOW_MS,
	maxRequests: COPY_EVENT_MAX_PER_MINUTE,
	maxBuckets: 1000
});

export function resetAnalyticsRateLimitsForTests(): void {
	copyEventLimiter.clear();
}

export interface DocsAnalyticsSummary {
	workspaceSlug: string;
	zeroResultQueries: ZeroResultQueryStat[];
	copyMarkdown: {
		total: number;
		topPages: CopyMarkdownPageStat[];
	};
	mcpTools: {
		total: number;
		errorCount: number;
		tools: McpToolStat[];
	};
	zeroResultQueriesTotal: number;
	readerEscalationsTotal: number;
}

export async function recordPageCopyEvent(
	input: { pagePath: unknown },
	actor: { id: string; name?: string; rbacRole?: RbacRole | null },
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ recorded: boolean; eventId?: string; reason?: 'rate_limited' }> {
	const pagePath = typeof input.pagePath === 'string' ? normalizePagePath(input.pagePath) : '';
	if (!pagePath || !isValidPagePath(pagePath)) {
		throw new AnalyticsInputError('Invalid page path');
	}
	if (actor.rbacRole && !canAccessPage(actor.rbacRole, 'pages:read', pagePath)) {
		throw new AnalyticsInputError('Access denied for page');
	}
	const rate = copyEventLimiter.consume(`copy:${workspaceSlug}:${actor.id || 'unknown'}`);
	if (!rate.allowed) return { recorded: false, reason: 'rate_limited' };
	const page = await findPageByPath(pagePath, workspaceSlug);
	if (
		!page ||
		(actor.rbacRole &&
			!canRead(
				authenticatedReader(actor.rbacRole, {
					workspaceSlug,
					...(page.workspaceId ? { workspaceId: page.workspaceId } : {}),
					...(page.organizationId ? { organizationId: page.organizationId } : {})
				}),
				page
			))
	) {
		// Same error for missing and inaccessible pages to avoid existence oracles.
		throw new AnalyticsInputError('Page not found');
	}
	const event = await insertDocsEvent({
		workspaceId: workspaceSlug,
		eventType: 'copy_markdown',
		pageId: page.id,
		pagePath: page.path,
		metadata: {}
	});
	await recordEvent({
		workspaceSlug,
		type: 'copy_markdown',
		actorKind: 'human',
		actorId: actor.id || null,
		path: page.path,
		meta: { docsEventId: event.id }
	});
	return { recorded: true, eventId: event.id };
}

export interface PublicCopyMarkdownEventInput {
	workspaceSlug: string;
	pageId?: string | null;
	pagePath: string;
}

/**
 * Records a public anonymous `copy_markdown` in `docs_events` and the unified
 * `events` table (`actor_kind: 'human'`). Callers have already validated public
 * visibility and consumed a hashed-IP rate-limit bucket; no raw client address
 * is accepted or stored here.
 */
export async function recordPublicCopyMarkdownEvent(
	input: PublicCopyMarkdownEventInput
): Promise<{ eventId: string }> {
	const pagePath = normalizePagePath(input.pagePath);
	if (!pagePath || !isValidPagePath(pagePath)) {
		throw new AnalyticsInputError('Invalid page path');
	}
	const event = await insertDocsEvent({
		workspaceId: input.workspaceSlug,
		eventType: 'copy_markdown',
		pageId: input.pageId ?? null,
		pagePath,
		metadata: {}
	});
	await recordEvent({
		workspaceSlug: input.workspaceSlug,
		type: 'copy_markdown',
		actorKind: 'human',
		actorId: null,
		path: pagePath,
		meta: { docsEventId: event.id }
	});
	return { eventId: event.id };
}

export async function recordMcpToolCall(input: {
	workspaceSlug: string;
	toolName: unknown;
	success: unknown;
	durationMs?: unknown;
}): Promise<{ eventId: string }> {
	const toolName = typeof input.toolName === 'string' ? input.toolName.trim() : '';
	if (!toolName || toolName.length > 100 || !/^[A-Za-z0-9_.:-]+$/.test(toolName)) {
		throw new AnalyticsInputError('Invalid MCP tool name');
	}
	if (typeof input.success !== 'boolean') {
		throw new AnalyticsInputError('Invalid MCP tool outcome');
	}
	const rawDuration =
		typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)
			? input.durationMs
			: 0;
	const durationMs = Math.round(Math.min(Math.max(rawDuration, 0), 3_600_000));
	const event = await insertDocsEvent({
		workspaceId: input.workspaceSlug,
		eventType: 'mcp_tool_call',
		metadata: { toolName, success: input.success, durationMs }
	});
	await recordEvent({
		workspaceSlug: input.workspaceSlug,
		type: 'mcp_tool_call',
		actorKind: 'ai_agent',
		actorId: null,
		path: '',
		meta: { toolName, success: input.success, durationMs }
	});
	return { eventId: event.id };
}

export async function getDocsAnalyticsSummary(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<DocsAnalyticsSummary> {
	const [
		zeroResultQueries,
		copyMarkdown,
		mcpTools,
		zeroResultQueriesTotal,
		readerEscalationsTotal
	] = await Promise.all([
		listTopZeroResultQueries(workspaceSlug, 10),
		getCopyMarkdownStats(workspaceSlug, 10),
		getMcpToolCallStats(workspaceSlug, 20),
		countTopZeroResultQueries(workspaceSlug),
		countReaderEscalations(workspaceSlug)
	]);
	return {
		workspaceSlug,
		zeroResultQueries,
		copyMarkdown,
		mcpTools,
		zeroResultQueriesTotal,
		readerEscalationsTotal
	};
}
