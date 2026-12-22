import { isValidSegment, normalizeSegment } from '../../domain/page/page-path.js';
import { isValidUuid } from '../db/record-id.js';
import { readAssetBinary, type AssetBinaryResult } from './asset.service.js';
import { getPublicPages } from './public-docs.service.js';

function pageReferencesAsset(content: string, assetId: string): boolean {
	return content.toLowerCase().includes(`/_api/assets/${assetId.toLowerCase()}`);
}

/**
 * Anonymous, workspace-scoped asset read for public docs. An asset is readable
 * only when it belongs to the exact workspace and is referenced by at least one
 * exposed public+published+non-excluded page (or inherited manifest config is
 * valid). Invalid workspace/manifest/reference all resolve to null (404).
 */
export async function readPublicAssetBinary(
	workspaceSlug: string,
	assetId: string
): Promise<AssetBinaryResult | null> {
	const slug = normalizeSegment(workspaceSlug);
	if (!slug || slug !== workspaceSlug || !isValidSegment(slug)) return null;
	if (!isValidUuid(assetId)) return null;
	const pages = await getPublicPages(slug);
	if (pages.length === 0) return null;
	if (!pages.some((page) => pageReferencesAsset(page.content, assetId))) return null;
	return readAssetBinary(assetId, slug);
}
