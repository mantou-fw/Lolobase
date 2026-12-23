import { createHash } from 'node:crypto';
import { isValidPagePath, normalizePagePath } from '../../domain/page/page-path.js';
import { chunkMarkdownDocument } from '../../domain/reader/doc-chunking.js';
import { isEmbeddingConfigured, type ReaderProviderConfig } from '../config/reader-config.js';
import { getActiveTransaction, withTx } from '../db/client.js';
import { isValidUuid } from '../db/record-id.js';
import { getTenantContext, runWithTenantContext } from '../db/tenant-context.js';
import {
	findWorkspaceBySlug,
	findWorkspaceTenantScopeById
} from '../repositories/workspace.repo.js';
import {
	applyDocChunkReindex,
	listDocChunkIndexState,
	type DocChunkInsert
} from '../repositories/reader.repo.js';
import { getPublicPages } from './public-docs.service.js';
import {
	assertEmbeddingProviderConfigured,
	embedTexts,
	getReaderProviderConfig
} from './reader-provider.service.js';

export interface ReindexDocsOptions {
	/** When provided, only these page paths are checked/replaced (incremental mode). */
	pagePaths?: string[];
	fetchImpl?: typeof fetch;
	config?: ReaderProviderConfig;
}

export interface ReindexDocsReport {
	workspaceSlug: string;
	mode: 'full' | 'incremental';
	pagesTotal: number;
	pagesIndexed: number;
	pagesSkipped: number;
	chunksInserted: number;
	chunksDeleted: number;
}

function chunkHash(input: {
	pagePath: string;
	anchor: string;
	heading: string;
	content: string;
}): string {
	return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

function embeddingInput(heading: string, content: string): string {
	const combined = heading ? `${heading}\n\n${content}` : content;
	return combined.slice(0, 8000);
}

export async function reindexWorkspaceDocs(
	workspaceSlug: string,
	options: ReindexDocsOptions = {}
): Promise<ReindexDocsReport> {
	const config = options.config ?? getReaderProviderConfig();
	assertEmbeddingProviderConfigured(config);
	const workspace = await findWorkspaceBySlug(workspaceSlug);
	if (!workspace) throw new Error(`Workspace "${workspaceSlug}" not found`);

	const publicPages = await getPublicPages(workspace.slug);
	const incremental = Array.isArray(options.pagePaths);
	let targetPaths: Set<string> | null = null;
	if (incremental) {
		targetPaths = new Set<string>();
		for (const rawPath of options.pagePaths ?? []) {
			const normalized = normalizePagePath(rawPath);
			if (!normalized || !isValidPagePath(normalized)) {
				throw new Error(`Invalid page path: ${rawPath}`);
			}
			targetPaths.add(normalized);
		}
	}
	const exposedPageIds = publicPages.map((page) => page.id);
	const exposedPaths = new Set(publicPages.map((page) => page.path));
	const targetPages = targetPaths
		? publicPages.filter((page) => targetPaths!.has(page.path))
		: publicPages;
	const removePagePaths = targetPaths
		? [...targetPaths].filter((pagePath) => !exposedPaths.has(pagePath))
		: [];

	const pagesToReplace: Array<{
		pageId: string;
		pagePath: string;
		chunks: Array<{
			chunkIndex: number;
			content: string;
			heading: string;
			headingPath: string[];
			anchor: string;
			tokenCount: number;
			contentHash: string;
		}>;
	}> = [];
	let pagesSkipped = 0;

	for (const page of targetPages) {
		const plans = chunkMarkdownDocument(page.content).map((plan) => ({
			...plan,
			contentHash: chunkHash({
				pagePath: page.path,
				anchor: plan.anchor,
				heading: plan.heading,
				content: plan.content
			})
		}));
		const existing = await listDocChunkIndexState(page.id, workspace.slug);
		const unchanged =
			existing.length === plans.length &&
			existing.every(
				(row, index) =>
					row.chunkIndex === index &&
					row.contentHash === plans[index]!.contentHash &&
					row.hasEmbedding
			);
		if (unchanged) {
			pagesSkipped += 1;
			continue;
		}
		pagesToReplace.push({ pageId: page.id, pagePath: page.path, chunks: plans });
	}

	const embeddingTexts: string[] = [];
	for (const page of pagesToReplace) {
		for (const chunk of page.chunks) {
			embeddingTexts.push(embeddingInput(chunk.heading, chunk.content));
		}
	}
	const vectors =
		embeddingTexts.length > 0
			? await embedTexts(embeddingTexts, { fetchImpl: options.fetchImpl, config })
			: [];
	if (vectors.length !== embeddingTexts.length) {
		throw new Error('Embedding provider returned an unexpected number of vectors');
	}

	let vectorIndex = 0;
	const chunkRows: DocChunkInsert[] = [];
	for (const page of pagesToReplace) {
		for (const chunk of page.chunks) {
			const embedding = vectors[vectorIndex]!;
			vectorIndex += 1;
			chunkRows.push({
				pageId: page.pageId,
				pagePath: page.pagePath,
				chunkIndex: chunk.chunkIndex,
				heading: chunk.heading,
				anchor: chunk.anchor,
				content: chunk.content,
				contentHash: chunk.contentHash,
				tokenCount: chunk.tokenCount,
				embedding,
				metadata: {
					headingPath: chunk.headingPath
				}
			});
		}
	}

	const writeResult = await applyDocChunkReindex({
		workspaceSlug: workspace.slug,
		pruneToExposedPageIds: !incremental,
		exposedPageIds,
		replacePageIds: pagesToReplace.map((page) => page.pageId),
		removePagePaths,
		chunks: chunkRows
	});

	return {
		workspaceSlug: workspace.slug,
		mode: incremental ? 'incremental' : 'full',
		pagesTotal: publicPages.length,
		pagesIndexed: pagesToReplace.length,
		pagesSkipped,
		chunksInserted: writeResult.insertedCount,
		chunksDeleted: writeResult.deletedCount
	};
}

/** Payload accepted by the `reader.reindex` pg-boss queue. */
export interface ReaderReindexJobPayload {
	orgId: string;
	workspaceId: string;
	/** Incremental page paths; when omitted the whole workspace is reindexed. */
	pagePaths?: string[];
}

export type ReaderReindexJobResult =
	| ({ status: 'indexed' } & ReindexDocsReport)
	| {
			status: 'skipped';
			reason: 'embedding_provider_unconfigured' | 'workspace_not_found';
			workspaceSlug?: string;
	  };

/**
 * Validates the tenant-scoped `reader.reindex` payload. `orgId` and
 * `workspaceId` are both mandatory (unlike the generic BaseJobPayload, a
 * workspace-scoped reindex cannot run without a workspace).
 */
export function assertReaderReindexJobPayload(
	payload: unknown
): asserts payload is ReaderReindexJobPayload {
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
		throw new Error('reader.reindex payload must be an object with orgId and workspaceId');
	}
	const candidate = payload as Record<string, unknown>;
	if (typeof candidate.orgId !== 'string' || !isValidUuid(candidate.orgId)) {
		throw new Error('reader.reindex payload requires a valid UUID orgId');
	}
	if (typeof candidate.workspaceId !== 'string' || !isValidUuid(candidate.workspaceId)) {
		throw new Error('reader.reindex payload requires a valid UUID workspaceId');
	}
	if (
		candidate.pagePaths !== undefined &&
		(!Array.isArray(candidate.pagePaths) ||
			candidate.pagePaths.length === 0 ||
			candidate.pagePaths.some((path) => typeof path !== 'string' || !path.trim()))
	) {
		throw new Error('reader.reindex pagePaths must be a non-empty array of page paths when provided');
	}
}

/**
 * Worker implementation for `reader.reindex`: resolves the workspace under the
 * payload's TenantContext, verifies it belongs to `orgId`, and reindexes public
 * docs chunks. When no embedding provider is configured the job succeeds as a
 * no-op so lexical-only deployments do not accumulate retry storms.
 */
export async function processReaderReindexJob(
	payload: ReaderReindexJobPayload,
	options: ReindexDocsOptions = {}
): Promise<ReaderReindexJobResult> {
	assertReaderReindexJobPayload(payload);

	const activeTenant = getTenantContext();
	if (activeTenant?.orgId && activeTenant.orgId !== payload.orgId) {
		throw new Error('reader.reindex payload orgId does not match the active tenant context');
	}

	const run = async (): Promise<ReaderReindexJobResult> => {
		const scope = await findWorkspaceTenantScopeById(payload.workspaceId);
		if (!scope) {
			return { status: 'skipped', reason: 'workspace_not_found' };
		}
		if (scope.organizationId !== payload.orgId) {
			throw new Error('reader.reindex payload workspaceId does not belong to orgId');
		}
		const config = options.config ?? getReaderProviderConfig();
		if (!isEmbeddingConfigured(config)) {
			return {
				status: 'skipped',
				reason: 'embedding_provider_unconfigured',
				workspaceSlug: scope.slug
			};
		}
		const report = await reindexWorkspaceDocs(scope.slug, {
			...options,
			...(payload.pagePaths ? { pagePaths: payload.pagePaths } : {})
		});
		return { status: 'indexed', ...report };
	};

	// Queue workers already run inside runWithTenantContext + withTx; keep that
	// transaction so RLS settings and the job's retry semantics stay intact.
	if (getActiveTransaction() && activeTenant?.orgId === payload.orgId) {
		return run();
	}
	return runWithTenantContext(
		{ orgId: payload.orgId, workspaceId: payload.workspaceId, source: 'default' },
		() => withTx(run)
	);
}
