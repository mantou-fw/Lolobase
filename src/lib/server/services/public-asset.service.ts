import { createHash } from 'node:crypto';
import { isValidSegment, normalizeSegment } from '../../domain/page/page-path.js';
import { resolveManifestBranding } from '../../domain/docs/docs-manifest.js';
import { isValidUuid } from '../db/record-id.js';
import {
	extractPublicAssetIdsFromRenderedHtml,
	parsePublicAssetReference
} from '../security/sanitizer.js';
import { readAssetBinary, type AssetBinaryResult } from './asset.service.js';
import { getWorkspaceDocsSnippetMap } from './docs-snippet.service.js';
import { getPublicWorkspaceDocsManifest } from './docs-manifest.service.js';
import * as markdownService from './markdown.service.js';
import { getPublicPages, getPublicSiteOrigin, getPublicWorkspaceCacheContext } from './public-docs.service.js';
import { buildCacheKey, cacheDelete, cacheGetOrSet } from '../cache/cache-store.js';
import { BoundedLruCache } from '../security/cache.js';
import { anonymousReader, canRead } from '../../domain/page/page-access.js';

const PUBLIC_ASSET_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_PAGE_REF_ENTRIES = 2000;
const MAX_PAGE_REF_BYTES = 16 * 1024 * 1024;
const trackedPublicAssetCacheKeys = new Set<string>();
const pageRefCache = new BoundedLruCache<string, string[]>(
	MAX_PAGE_REF_ENTRIES,
	MAX_PAGE_REF_BYTES,
	(refs) => refs.reduce((total, ref) => total + ref.length * 2 + 24, 128)
);

function sha256(value: string): string {
	return createHash('sha256').update(value).digest('hex');
}

/** Clear cached public-asset reference sets (used by tests). */
export function clearPublicAssetReferenceCaches(): void {
	for (const key of trackedPublicAssetCacheKeys) {
		void cacheDelete(key);
	}
	trackedPublicAssetCacheKeys.clear();
	pageRefCache.clear();
}

async function collectExposedPublicAssetIds(
	workspaceSlug: string,
	requestOrigin?: string,
	bypassCache = false
): Promise<Set<string>> {
	const context = await getPublicWorkspaceCacheContext(workspaceSlug);
	if (!context) return new Set();
	const siteOrigin = getPublicSiteOrigin(requestOrigin);
	const key = buildCacheKey([
		'public',
		'asset-refs',
		context.orgId,
		context.workspaceId,
		context.contentRevision,
		context.slug,
		siteOrigin
	]);
	const compute = async (): Promise<string[]> => {
		const pages = (await getPublicPages(workspaceSlug)).filter((page) =>
			canRead(anonymousReader(), {
				path: page.path,
				visibility: 'public',
				publishState: 'published',
				workspaceSlug
			})
		);
		const result = new Set<string>();
		if (pages.length === 0) return [...result];
		const snippets = await getWorkspaceDocsSnippetMap(workspaceSlug);
		const manifest = await getPublicWorkspaceDocsManifest(workspaceSlug);
		const branding = manifest ? resolveManifestBranding(manifest, workspaceSlug) : null;
		if (branding) {
			for (const raw of [branding.logo, branding.favicon]) {
				if (!raw) continue;
				const reference = parsePublicAssetReference(raw, { siteOrigin });
				if (reference) result.add(reference.assetId);
			}
		}
		const snippetRevision = sha256(
			JSON.stringify(
				Object.entries(snippets).sort(([left], [right]) => left.localeCompare(right))
			)
		);
		for (const page of pages) {
			const contentHash = sha256(page.content);
			const pageKey = [
				workspaceSlug,
				page.id,
				page.updatedAt,
				contentHash,
				snippetRevision,
				siteOrigin
			].join('|');
			let pageRefs = bypassCache ? undefined : pageRefCache.get(pageKey);
			if (!pageRefs) {
				const rendered = markdownService.renderPublicMarkdownDocument(
					page.content,
					workspaceSlug,
					snippets,
					siteOrigin
				);
				pageRefs = [
					...extractPublicAssetIdsFromRenderedHtml(rendered.html, workspaceSlug, siteOrigin)
				];
				if (!bypassCache) pageRefCache.set(pageKey, pageRefs);
			}
			for (const assetId of pageRefs) result.add(assetId);
		}
		return [...result];
	};
	let refs: string[];
	if (bypassCache) {
		refs = await compute();
	} else {
		trackedPublicAssetCacheKeys.add(key);
		refs = await cacheGetOrSet<string[]>(key, PUBLIC_ASSET_CACHE_TTL_MS, compute);
	}
	return new Set(Array.isArray(refs) ? refs : []);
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
	options: { requestOrigin?: string; bypassCache?: boolean } = {}
): Promise<AssetBinaryResult | null> {
	const slug = normalizeSegment(workspaceSlug);
	if (!slug || slug !== workspaceSlug || !isValidSegment(slug)) return null;
	if (!isValidUuid(assetId)) return null;
	try {
		const references = await collectExposedPublicAssetIds(
			slug,
			options.requestOrigin,
			Boolean(options.bypassCache)
		);
		if (!references.has(assetId.toLowerCase())) return null;
		return await readAssetBinary(assetId, slug);
	} catch {
		return null;
	}
}
