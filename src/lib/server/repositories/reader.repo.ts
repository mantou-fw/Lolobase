import { and, asc, desc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { anonymousReader, canRead } from '../../domain/page/page-access.js';
import { withTx } from '../db/client.js';
import {
	docChunks,
	pages,
	readerEscalations,
	type ReaderEscalationRow,
	type ReaderEscalationStatus
} from '../db/schema.js';
import { isValidUuid } from '../db/record-id.js';
import { recordEvent } from './events.repo.js';
import {
	findWorkspaceScope,
	openWorkspaceScope,
	requireWorkspaceIdBySlug
} from './workspace-scope.js';

export interface ReaderChunkMatch {
	pageId: string;
	pagePath: string;
	title: string;
	chunkIndex: number;
	content: string;
	heading: string;
	anchor: string;
	metadata: Record<string, unknown>;
	similarity: number;
}

export interface DocChunkIndexState {
	chunkIndex: number;
	contentHash: string;
	hasEmbedding: boolean;
}

export interface DocChunkInsert {
	pageId: string;
	pagePath: string;
	chunkIndex: number;
	heading: string;
	anchor: string;
	content: string;
	contentHash: string;
	tokenCount: number;
	embedding: number[];
	metadata: Record<string, unknown>;
}

export interface ApplyDocChunkReindexInput {
	workspaceSlug: string;
	/** When true, chunks for pages outside exposedPageIds are removed (full reindex). */
	pruneToExposedPageIds?: boolean;
	exposedPageIds?: string[];
	replacePageIds?: string[];
	removePagePaths?: string[];
	chunks?: DocChunkInsert[];
}

export interface DocChunkReindexWriteResult {
	deletedCount: number;
	insertedCount: number;
}

export interface ReaderEscalationEntry {
	id: string;
	workspaceId: string;
	question: string;
	pagePath: string;
	pageUrl: string;
	contact: string;
	status: ReaderEscalationStatus;
	createdAt: string;
}

function mapEscalation(row: ReaderEscalationRow, workspaceSlug: string): ReaderEscalationEntry {
	return {
		id: row.id,
		workspaceId: workspaceSlug,
		question: row.question,
		pagePath: row.pagePath,
		pageUrl: row.pageUrl,
		contact: row.contact,
		status: row.status,
		createdAt: row.createdAt.toISOString()
	};
}

/** Lightweight existence/read-model queries avoid loading page content for validation/citations. */
export async function hasAnyPublicPublishedPage(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<boolean> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceSlug);
	if (!wsUuid) return false;
	const rows = await db
		.select({
			path: pages.slug,
			visibility: pages.visibility,
			status: pages.status,
			workspaceId: pages.workspaceId,
			organizationId: pages.organizationId
		})
		.from(pages)
		.where(
			and(
				eq(pages.workspaceId, wsUuid),
				eq(pages.visibility, 'public'),
				eq(pages.status, 'published')
			)
		)
		.limit(10);
	return rows.some((row) =>
		canRead(anonymousReader(), {
			path: row.path,
			visibility: row.visibility,
			publishState: row.status,
			workspaceId: row.workspaceId,
			organizationId: row.organizationId ?? undefined
		})
	);
}

export async function listPublicReaderPageSummaries(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<Array<{ path: string; title: string }>> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceSlug);
	if (!wsUuid) return [];
	const rows = await db
		.select({
			path: pages.slug,
			title: pages.title,
			visibility: pages.visibility,
			status: pages.status,
			workspaceId: pages.workspaceId,
			organizationId: pages.organizationId
		})
		.from(pages)
		.where(
			and(
				eq(pages.workspaceId, wsUuid),
				eq(pages.visibility, 'public'),
				eq(pages.status, 'published')
			)
		)
		.orderBy(asc(pages.slug));
	return rows
		.filter((row) =>
			canRead(anonymousReader(), {
				path: row.path,
				visibility: row.visibility,
				publishState: row.status,
				workspaceId: row.workspaceId,
				organizationId: row.organizationId ?? undefined
			})
		)
		.map((row) => ({ path: row.path, title: row.title }));
}

/** Cosine-distance search with hard workspace + public visibility predicates. */
export async function searchPublicDocChunks(input: {
	workspaceSlug: string;
	queryEmbedding: number[];
	minSimilarity: number;
	limit: number;
	allowedPagePaths?: string[];
}): Promise<ReaderChunkMatch[]> {
	if (input.queryEmbedding.length === 0) return [];
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(input.workspaceSlug);
	if (!wsUuid) return [];
	const allowedPagePaths =
		input.allowedPagePaths === undefined
			? null
			: [...new Set(input.allowedPagePaths)].filter(Boolean);
	if (allowedPagePaths && allowedPagePaths.length === 0) return [];
	const vectorLiteral = `[${input.queryEmbedding.join(',')}]`;
	const distance = sql<number>`(${docChunks.embedding} <=> ${vectorLiteral}::vector)`;
	const similarity = sql<number>`(1 - (${docChunks.embedding} <=> ${vectorLiteral}::vector))::float8`;
	const rows = await db
		.select({
			pageId: docChunks.pageId,
			pagePath: pages.slug,
			title: pages.title,
			chunkIndex: docChunks.chunkIndex,
			content: docChunks.content,
			heading: docChunks.heading,
			anchor: docChunks.anchor,
			metadata: docChunks.metadata,
			similarity
		})
		.from(docChunks)
		.innerJoin(
			pages,
			and(eq(pages.id, docChunks.pageId), eq(pages.workspaceId, docChunks.workspaceId))
		)
		.where(
			and(
				eq(docChunks.workspaceId, wsUuid),
				eq(docChunks.visibility, 'public'),
				eq(pages.workspaceId, wsUuid),
				eq(pages.visibility, 'public'),
				eq(pages.status, 'published'),
				sql`${docChunks.embedding} IS NOT NULL`,
				sql`(1 - (${docChunks.embedding} <=> ${vectorLiteral}::vector)) >= ${input.minSimilarity}`,
				...(allowedPagePaths ? [inArray(pages.slug, allowedPagePaths)] : [])
			)
		)
		.orderBy(asc(distance))
		.limit(Math.min(Math.max(Math.floor(input.limit), 1), 100));
	return rows
		.filter((row) =>
			canRead(anonymousReader(), {
				path: row.pagePath,
				visibility: 'public',
				publishState: 'published',
				workspaceId: wsUuid
			})
		)
		.map((row) => ({
			pageId: row.pageId,
			pagePath: row.pagePath,
			title: row.title,
			chunkIndex: row.chunkIndex,
			content: row.content,
			heading: row.heading,
			anchor: row.anchor,
			metadata:
				row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
					? row.metadata
					: {},
			similarity: Number(row.similarity) || 0
		}));
}

export async function listDocChunkIndexState(
	pageId: string,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<DocChunkIndexState[]> {
	if (!isValidUuid(pageId)) return [];
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceSlug);
	if (!wsUuid) return [];
	const rows = await db
		.select({
			chunkIndex: docChunks.chunkIndex,
			contentHash: docChunks.contentHash,
			hasEmbedding: sql<number>`CASE WHEN ${docChunks.embedding} IS NULL THEN 0 ELSE 1 END::int`
		})
		.from(docChunks)
		.where(and(eq(docChunks.workspaceId, wsUuid), eq(docChunks.pageId, pageId)))
		.orderBy(asc(docChunks.chunkIndex));
	return rows.map((row) => ({
		chunkIndex: row.chunkIndex,
		contentHash: row.contentHash,
		hasEmbedding: Number(row.hasEmbedding) > 0
	}));
}

export async function applyDocChunkReindex(
	input: ApplyDocChunkReindexInput
): Promise<DocChunkReindexWriteResult> {
	const now = new Date();
	const result = await withTx(async (tx) => {
		const wsUuid = await requireWorkspaceIdBySlug(tx, input.workspaceSlug);
		let deletedCount = 0;
		const exposedPageIds = [
			...new Set((input.exposedPageIds ?? []).filter((id) => isValidUuid(id)))
		];
		if (input.pruneToExposedPageIds) {
			const deleted = exposedPageIds.length
				? await tx
						.delete(docChunks)
						.where(
							and(
								eq(docChunks.workspaceId, wsUuid),
								notInArray(docChunks.pageId, exposedPageIds)
							)
						)
						.returning({ id: docChunks.id })
				: await tx
						.delete(docChunks)
						.where(eq(docChunks.workspaceId, wsUuid))
						.returning({ id: docChunks.id });
			deletedCount += deleted.length;
		}
		const replacePageIds = [
			...new Set((input.replacePageIds ?? []).filter((id) => isValidUuid(id)))
		];
		if (replacePageIds.length > 0) {
			const deleted = await tx
				.delete(docChunks)
				.where(
					and(
						eq(docChunks.workspaceId, wsUuid),
						inArray(docChunks.pageId, replacePageIds)
					)
				)
				.returning({ id: docChunks.id });
			deletedCount += deleted.length;
		}
		const removePagePaths = [...new Set((input.removePagePaths ?? []).filter(Boolean))];
		if (removePagePaths.length > 0) {
			const deleted = await tx
				.delete(docChunks)
				.where(
					and(
						eq(docChunks.workspaceId, wsUuid),
						inArray(docChunks.pagePath, removePagePaths)
					)
				)
				.returning({ id: docChunks.id });
			deletedCount += deleted.length;
		}
		const chunkRows = (input.chunks ?? []).filter(
			(chunk) => isValidUuid(chunk.pageId) && chunk.embedding.length > 0
		);
		if (chunkRows.length > 0) {
			await tx.insert(docChunks).values(
				chunkRows.map((chunk) => ({
					workspaceId: wsUuid,
					pageId: chunk.pageId,
					pagePath: chunk.pagePath,
					chunkIndex: chunk.chunkIndex,
					heading: chunk.heading,
					anchor: chunk.anchor,
					content: chunk.content,
					contentHash: chunk.contentHash,
					tokenCount: chunk.tokenCount,
					embedding: chunk.embedding,
					visibility: 'public' as const,
					metadata: chunk.metadata,
					createdAt: now,
					updatedAt: now
				}))
			);
		}
		return { deletedCount, insertedCount: chunkRows.length };
	});
	return result;
}

export async function listDocChunksByWorkspace(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<
	Array<{
		pageId: string;
		pagePath: string;
		chunkIndex: number;
		heading: string;
		anchor: string;
		contentHash: string;
		hasEmbedding: boolean;
		visibility: string;
	}>
> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceSlug);
	if (!wsUuid) return [];
	const rows = await db
		.select({
			pageId: docChunks.pageId,
			pagePath: docChunks.pagePath,
			chunkIndex: docChunks.chunkIndex,
			heading: docChunks.heading,
			anchor: docChunks.anchor,
			contentHash: docChunks.contentHash,
			hasEmbedding: sql<number>`CASE WHEN ${docChunks.embedding} IS NULL THEN 0 ELSE 1 END::int`,
			visibility: docChunks.visibility
		})
		.from(docChunks)
		.where(eq(docChunks.workspaceId, wsUuid))
		.orderBy(asc(docChunks.pagePath), asc(docChunks.chunkIndex));
	return rows.map((row) => ({
		...row,
		hasEmbedding: Number(row.hasEmbedding) > 0
	}));
}

export async function insertReaderEscalation(input: {
	workspaceId?: string;
	question: string;
	pagePath?: string;
	pageUrl?: string;
	contact?: string;
}): Promise<ReaderEscalationEntry> {
	const workspaceSlug = input.workspaceId ?? DEFAULT_WORKSPACE_SLUG;
	const { db, workspaceId: wsUuid } = await openWorkspaceScope(workspaceSlug);
	const [created] = await db
		.insert(readerEscalations)
		.values({
			workspaceId: wsUuid,
			question: input.question,
			pagePath: input.pagePath ?? '',
			pageUrl: input.pageUrl ?? '',
			contact: input.contact ?? '',
			status: 'open',
			createdAt: new Date()
		})
		.returning();
	if (!created) throw new Error('Failed to record reader handoff');
	await recordEvent({
		workspaceSlug,
		type: 'reader_escalation',
		actorKind: 'human',
		actorId: null,
		path: created.pagePath ?? '',
		meta: { status: created.status }
	});
	return mapEscalation(created, workspaceSlug);
}

export async function listReaderEscalations(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG,
	limit = 50
): Promise<ReaderEscalationEntry[]> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceSlug);
	if (!wsUuid) return [];
	const rows = await db
		.select()
		.from(readerEscalations)
		.where(eq(readerEscalations.workspaceId, wsUuid))
		.orderBy(desc(readerEscalations.createdAt))
		.limit(Math.min(Math.max(Math.floor(limit), 1), 200));
	return rows.map((row) => mapEscalation(row, workspaceSlug));
}

export async function findReaderEscalationById(
	id: string,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<ReaderEscalationEntry | null> {
	if (!isValidUuid(id)) return null;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceSlug);
	if (!wsUuid) return null;
	const [row] = await db
		.select()
		.from(readerEscalations)
		.where(and(eq(readerEscalations.workspaceId, wsUuid), eq(readerEscalations.id, id)))
		.limit(1);
	return row ? mapEscalation(row, workspaceSlug) : null;
}

