import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import type { DocsEventType } from '../db/schema.js';
import { docsEvents, readerEscalations, searchAnalytics } from '../db/schema.js';
import { isValidUuid } from '../db/record-id.js';
import { findWorkspaceScope, openWorkspaceScope } from './workspace-scope.js';

export interface DocsEventEntry {
	id: string;
	workspaceId: string;
	eventType: DocsEventType;
	pageId: string | null;
	pagePath: string;
	metadata: Record<string, unknown>;
	createdAt: string;
}

export interface ZeroResultQueryStat {
	query: string;
	count: number;
	lastSeen: string;
}

export interface CopyMarkdownPageStat {
	pagePath: string;
	count: number;
	lastSeen: string;
}

export interface McpToolStat {
	toolName: string;
	count: number;
	errorCount: number;
	lastSeen: string;
}

function toIso(value: unknown): string {
	if (value instanceof Date) return value.toISOString();
	const parsed = new Date(String(value ?? ''));
	return Number.isNaN(parsed.getTime()) ? new Date(0).toISOString() : parsed.toISOString();
}

function clampLimit(raw: number, fallback: number, max: number): number {
	const parsed = Number.isFinite(raw) ? Math.floor(raw) : fallback;
	return Math.min(Math.max(parsed, 1), max);
}

export async function insertDocsEvent(input: {
	workspaceId?: string;
	eventType: DocsEventType;
	pageId?: string | null;
	pagePath?: string;
	metadata?: Record<string, unknown>;
}): Promise<DocsEventEntry> {
	const workspaceSlug = input.workspaceId ?? DEFAULT_WORKSPACE_SLUG;
	const { db, workspaceId: wsUuid } = await openWorkspaceScope(workspaceSlug);
	const pageId = input.pageId && isValidUuid(input.pageId) ? input.pageId : null;
	const [created] = await db
		.insert(docsEvents)
		.values({
			workspaceId: wsUuid,
			eventType: input.eventType,
			pageId,
			pagePath: input.pagePath ?? '',
			metadata: input.metadata ?? {},
			createdAt: new Date()
		})
		.returning();
	if (!created) throw new Error('Failed to record docs event');
	return {
		id: created.id,
		workspaceId: workspaceSlug,
		eventType: created.eventType,
		pageId: created.pageId,
		pagePath: created.pagePath,
		metadata:
			created.metadata && typeof created.metadata === 'object' && !Array.isArray(created.metadata)
				? created.metadata
				: {},
		createdAt: created.createdAt.toISOString()
	};
}

export async function listTopZeroResultQueries(
	workspaceSlug: string,
	limit = 10
): Promise<ZeroResultQueryStat[]> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceSlug);
	if (!wsUuid) return [];
	const normalizedQuery = sql<string>`lower(btrim(regexp_replace(${searchAnalytics.query}, '[[:space:]]+', ' ', 'g')))`;
	const lastSeen = sql<Date>`max(${searchAnalytics.createdAt})`;
	const rows = await db
		.select({
			query: normalizedQuery,
			count: sql<number>`count(*)::int`,
			lastSeen
		})
		.from(searchAnalytics)
		.where(
			and(
				eq(searchAnalytics.workspaceId, wsUuid),
				eq(searchAnalytics.zeroResult, true),
				sql`btrim(${searchAnalytics.query}) <> ''`
			)
		)
		.groupBy(normalizedQuery)
		.orderBy(desc(sql`count(*)`), desc(lastSeen), asc(normalizedQuery))
		.limit(clampLimit(limit, 10, 50));
	return rows.map((row) => ({
		query: row.query,
		count: Number(row.count) || 0,
		lastSeen: toIso(row.lastSeen)
	}));
}

export async function countTopZeroResultQueries(
	workspaceSlug: string
): Promise<number> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceSlug);
	if (!wsUuid) return 0;
	const normalizedQuery = sql`lower(btrim(regexp_replace(${searchAnalytics.query}, '[[:space:]]+', ' ', 'g')))`;
	const [row] = await db
		.select({ count: sql<number>`count(distinct ${normalizedQuery})::int` })
		.from(searchAnalytics)
		.where(
			and(
				eq(searchAnalytics.workspaceId, wsUuid),
				eq(searchAnalytics.zeroResult, true),
				sql`btrim(${searchAnalytics.query}) <> ''`
			)
		);
	return Number(row?.count) || 0;
}

export async function countReaderEscalations(workspaceSlug: string): Promise<number> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceSlug);
	if (!wsUuid) return 0;
	const [row] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(readerEscalations)
		.where(eq(readerEscalations.workspaceId, wsUuid));
	return Number(row?.count) || 0;
}

export async function getCopyMarkdownStats(
	workspaceSlug: string,
	limit = 10
): Promise<{ total: number; topPages: CopyMarkdownPageStat[] }> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceSlug);
	if (!wsUuid) return { total: 0, topPages: [] };
	const [totalRow] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(docsEvents)
		.where(
			and(eq(docsEvents.workspaceId, wsUuid), eq(docsEvents.eventType, 'copy_markdown'))
		);
	const lastSeen = sql<Date>`max(${docsEvents.createdAt})`;
	const pageRows = await db
		.select({
			pagePath: docsEvents.pagePath,
			count: sql<number>`count(*)::int`,
			lastSeen
		})
		.from(docsEvents)
		.where(
			and(
				eq(docsEvents.workspaceId, wsUuid),
				eq(docsEvents.eventType, 'copy_markdown'),
				sql`${docsEvents.pagePath} <> ''`
			)
		)
		.groupBy(docsEvents.pagePath)
		.orderBy(desc(sql`count(*)`), desc(lastSeen), asc(docsEvents.pagePath))
		.limit(clampLimit(limit, 10, 50));
	return {
		total: Number(totalRow?.count) || 0,
		topPages: pageRows.map((row) => ({
			pagePath: row.pagePath,
			count: Number(row.count) || 0,
			lastSeen: toIso(row.lastSeen)
		}))
	};
}

export async function getMcpToolCallStats(
	workspaceSlug: string,
	limit = 20
): Promise<{ total: number; errorCount: number; tools: McpToolStat[] }> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceSlug);
	if (!wsUuid) return { total: 0, errorCount: 0, tools: [] };
	const isError = sql`(${docsEvents.metadata}->>'success') = 'false'`;
	const [totalRow] = await db
		.select({
			total: sql<number>`count(*)::int`,
			errorCount: sql<number>`coalesce(sum(CASE WHEN ${isError} THEN 1 ELSE 0 END), 0)::int`
		})
		.from(docsEvents)
		.where(
			and(eq(docsEvents.workspaceId, wsUuid), eq(docsEvents.eventType, 'mcp_tool_call'))
		);
	const toolName = sql<string>`coalesce(${docsEvents.metadata}->>'toolName', '')`;
	const lastSeen = sql<Date>`max(${docsEvents.createdAt})`;
	const toolRows = await db
		.select({
			toolName,
			count: sql<number>`count(*)::int`,
			errorCount: sql<number>`coalesce(sum(CASE WHEN ${isError} THEN 1 ELSE 0 END), 0)::int`,
			lastSeen
		})
		.from(docsEvents)
		.where(
			and(
				eq(docsEvents.workspaceId, wsUuid),
				eq(docsEvents.eventType, 'mcp_tool_call'),
				sql`${toolName} <> ''`
			)
		)
		.groupBy(toolName)
		.orderBy(desc(sql`count(*)`), desc(lastSeen), asc(toolName))
		.limit(clampLimit(limit, 20, 100));
	return {
		total: Number(totalRow?.total) || 0,
		errorCount: Number(totalRow?.errorCount) || 0,
		tools: toolRows.map((row) => ({
			toolName: row.toolName,
			count: Number(row.count) || 0,
			errorCount: Number(row.errorCount) || 0,
			lastSeen: toIso(row.lastSeen)
		}))
	};
}
