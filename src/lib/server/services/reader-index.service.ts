import { createHash } from 'node:crypto';
import { isValidPagePath, normalizePagePath } from '../../domain/page/page-path.js';
import { chunkMarkdownDocument } from '../../domain/reader/doc-chunking.js';
import type { ReaderProviderConfig } from '../config/reader-config.js';
import { findWorkspaceBySlug } from '../repositories/workspace.repo.js';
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
