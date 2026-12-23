import { createHash } from 'node:crypto';
import { isValidSegment, normalizeSegment } from '../../domain/page/page-path.js';
import { resolveManifestBranding } from '../../domain/docs/docs-manifest.js';
import { isValidUuid } from '../db/record-id.js';
import { BoundedLruCache } from '../security/cache.js';
import {
	extractPublicAssetIdsFromRenderedHtml,
	parsePublicAssetReference
} from '../security/sanitizer.js';
import { readAssetBinary, type AssetBinaryResult } from './asset.service.js';
import { getWorkspaceDocsSnippetMap } from './docs-snippet.service.js';
import { getPublicWorkspaceDocsManifest } from './docs-manifest.service.js';
import * as markdownService from './markdown.service.js';
import { getPublicPages, getPublicSiteOrigin } from './public-docs.service.js';
import { anonymousReader, canRead } from '../../domain/page/page-access.js';

const WORKSPACE_INDEX_TTL_MS = 30_000;
const MAX_WORKSPACE_INDEX_ENTRIES = 100;
const MAX_WORKSPACE_INDEX_BYTES = 4 * 1024 * 1024;
const MAX_PAGE_REF_ENTRIES = 1000;
const MAX_PAGE_REF_BYTES = 8 * 1024 * 1024;

interface CachedWorkspaceIndex {
	revision: string;
	refs: Set<string>;
	expiresAt: number;
}

function estimateRefsBytes(refs: Set<string>): number {
	let bytes = 64;
	for (const ref of refs) bytes += ref.length * 2 + 32;
	return bytes;
}

const workspaceIndexCache = new BoundedLruCache<string, CachedWorkspaceIndex>(
	MAX_WORKSPACE_INDEX_ENTRIES,
	MAX_WORKSPACE_INDEX_BYTES,
	(entry) => estimateRefsBytes(entry.refs) + 256
);
const pageRefCache = new BoundedLruCache<string, Set<string>>(
	MAX_PAGE_REF_ENTRIES,
	MAX_PAGE_REF_BYTES,
	(refs) => estimateRefsBytes(refs)
);

function sha256(value: string): string {
	return createHash('sha256').update(value).digest('hex');
}

/** Clear bounded public-asset reference caches (used by tests). */
export function clearPublicAssetReferenceCaches(): void {
	workspaceIndexCache.clear();
	pageRefCache.clear();
}

async function collectExposedPublicAssetIds(
	workspaceSlug: string,
	requestOrigin?: string
): Promise<Set<string>> {
	const pages = (await getPublicPages(workspaceSlug)).filter((page) =>
		canRead(anonymousReader(), {
			path: page.path,
			visibility: 'public',
			publishState: 'published',
			workspaceSlug
		})
	);
	const result = new Set<string>();
	if (pages.length === 0) return result;
	const snippets = await getWorkspaceDocsSnippetMap(workspaceSlug);
	const manifest = await getPublicWorkspaceDocsManifest(workspaceSlug);
	const siteOrigin = getPublicSiteOrigin(requestOrigin);
	const branding = manifest ? resolveManifestBranding(manifest, workspaceSlug) : null;
	const brandingRefs = new Set<string>();
	if (branding) {
		for (const raw of [branding.logo, branding.favicon]) {
			if (!raw) continue;
			const reference = parsePublicAssetReference(raw, { siteOrigin });
			if (reference) brandingRefs.add(reference.assetId);
		}
	}
	const pageFingerprints = pages.map((page) => ({
		page,
		contentHash: sha256(page.content)
	}));
	const snippetRevision = sha256(
		JSON.stringify(
			Object.entries(snippets).sort(([left], [right]) => left.localeCompare(right))
		)
	);
	const revision = sha256(
		JSON.stringify({
			pages: pageFingerprints.map(({ page, contentHash }) => [
				page.id,
				page.path,
				page.updatedAt,
				contentHash
			]),
			snippetRevision,
			branding: [branding?.logo ?? '', branding?.favicon ?? ''],
			siteOrigin
		})
	);
	const now = Date.now();
	const cachedWorkspace = workspaceIndexCache.get(workspaceSlug);
	if (
		cachedWorkspace &&
		cachedWorkspace.revision === revision &&
		cachedWorkspace.expiresAt > now
	) {
		return new Set(cachedWorkspace.refs);
	}

	const refs = new Set(brandingRefs);
	for (const { page, contentHash } of pageFingerprints) {
		const pageKey = [
			workspaceSlug,
			page.id,
			page.updatedAt,
			contentHash,
			snippetRevision,
			siteOrigin
		].join('|');
		let pageRefs = pageRefCache.get(pageKey);
		if (!pageRefs) {
			const rendered = markdownService.renderPublicMarkdownDocument(
				page.content,
				workspaceSlug,
				snippets,
				siteOrigin
			);
			pageRefs = extractPublicAssetIdsFromRenderedHtml(
				rendered.html,
				workspaceSlug,
				siteOrigin
			);
			pageRefCache.set(pageKey, pageRefs);
		}
		for (const assetId of pageRefs) refs.add(assetId);
	}
	workspaceIndexCache.set(workspaceSlug, {
		revision,
		refs: new Set(refs),
		expiresAt: now + WORKSPACE_INDEX_TTL_MS
	});
	return refs;
}

/**
 * Anonymous, workspace-scoped asset read for public docs. An asset is readable
 * only when it belongs to the exact workspace and is referenced by rendered
 * output of at least one exposed public+published+non-excluded page or by
 * rewritten manifest branding logo/favicon assets. Render/parse failures and
 * invalid workspace/manifest references all resolve to null (uniform 404).
 */
export async function readPublicAssetBinary(
	workspaceSlug: string,
	assetId: string,
	options: { requestOrigin?: string } = {}
): Promise<AssetBinaryResult | null> {
	const slug = normalizeSegment(workspaceSlug);
	if (!slug || slug !== workspaceSlug || !isValidSegment(slug)) return null;
	if (!isValidUuid(assetId)) return null;
	try {
		const references = await collectExposedPublicAssetIds(slug, options.requestOrigin);
		if (!references.has(assetId.toLowerCase())) return null;
		return await readAssetBinary(assetId, slug);
	} catch {
		return null;
	}
}
