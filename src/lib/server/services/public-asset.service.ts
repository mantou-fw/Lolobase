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
import { renderPublicMarkdownDocument } from './markdown.service.js';
import { getPublicPages, getPublicSiteOrigin } from './public-docs.service.js';

async function collectExposedPublicAssetIds(
	workspaceSlug: string,
	requestOrigin?: string
): Promise<Set<string>> {
	const ids = new Set<string>();
	const pages = await getPublicPages(workspaceSlug);
	if (pages.length === 0) return ids;
	const snippets = await getWorkspaceDocsSnippetMap(workspaceSlug);
	const manifest = await getPublicWorkspaceDocsManifest(workspaceSlug);
	const siteOrigin = getPublicSiteOrigin(requestOrigin);
	if (manifest) {
		const branding = resolveManifestBranding(manifest, workspaceSlug);
		for (const raw of [branding.logo, branding.favicon]) {
			if (!raw) continue;
			const reference = parsePublicAssetReference(raw, { siteOrigin });
			if (reference) ids.add(reference.assetId);
		}
	}
	for (const page of pages) {
		const rendered = renderPublicMarkdownDocument(page.content, workspaceSlug, snippets, siteOrigin);
		for (const assetId of extractPublicAssetIdsFromRenderedHtml(
			rendered.html,
			workspaceSlug,
			siteOrigin
		)) {
			ids.add(assetId);
		}
	}
	return ids;
}

/**
 * Anonymous, workspace-scoped asset read for public docs. An asset is readable
 * only when it belongs to the exact workspace and is referenced by rendered
 * output of at least one exposed public+published+non-excluded page or by
 * rewritten manifest branding logo/favicon assets. Invalid workspace/manifest/
 * reference all resolve to null (404).
 */
export async function readPublicAssetBinary(
	workspaceSlug: string,
	assetId: string,
	options: { requestOrigin?: string } = {}
): Promise<AssetBinaryResult | null> {
	const slug = normalizeSegment(workspaceSlug);
	if (!slug || slug !== workspaceSlug || !isValidSegment(slug)) return null;
	if (!isValidUuid(assetId)) return null;
	const references = await collectExposedPublicAssetIds(slug, options.requestOrigin);
	if (!references.has(assetId.toLowerCase())) return null;
	return readAssetBinary(assetId, slug);
}
