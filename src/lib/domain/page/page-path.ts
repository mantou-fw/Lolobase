export interface BreadcrumbItem {
	label: string;
	path: string;
	isLast: boolean;
}

export const RESERVED_PREFIX = '_';
/**
 * Root-level segments owned by public product routes: `w` mounts public
 * documentation (`/w/{workspace}/...`) and `mcp` is the reserved per-workspace
 * anonymous MCP endpoint (`/w/{workspace}/mcp`, PHASE1-SPEC E4.1). Wiki pages
 * can never use these as their first path segment.
 */
export const RESERVED_ROOT_SEGMENTS = new Set(['w', 'mcp']);
export const MAX_PATH_SEGMENT_BYTES = 240;

const VALID_SEGMENT_RE = /^[\p{L}\p{N}\p{M}]+(?:-[\p{L}\p{N}\p{M}]+)*$/u;

export function decodeSafePath(rawPath: string): string {
	try {
		return decodeURIComponent(rawPath);
	} catch {
		return rawPath;
	}
}

export function normalizeSegment(rawSegment: string): string {
	return rawSegment
		.normalize('NFC')
		.trim()
		.toLowerCase()
		.replace(/[\s_]+/g, '-')
		.replace(/-+/g, '-')
		.replace(/^-+|-+$/g, '');
}

export function normalizePagePath(rawPath: string): string {
	const decoded = decodeSafePath(rawPath).replace(/\\/g, '/');
	return decoded
		.split('/')
		.map(normalizeSegment)
		.filter((segment) => segment.length > 0)
		.join('/');
}

export function isReservedPath(path: string): boolean {
	const rawFirst = (path.replace(/^\/+/, '').split('/')[0] ?? '').trim().toLowerCase();
	return rawFirst.startsWith(RESERVED_PREFIX) || RESERVED_ROOT_SEGMENTS.has(rawFirst);
}

export function isValidSegment(segment: string): boolean {
	if (!segment || segment.startsWith(RESERVED_PREFIX)) return false;
	if (new TextEncoder().encode(segment).length > MAX_PATH_SEGMENT_BYTES) return false;
	return VALID_SEGMENT_RE.test(segment);
}

export function isValidPagePath(rawPath: string): boolean {
	const trimmed = decodeSafePath(rawPath).replace(/^\/+|\/+$/g, '');
	if (!trimmed || isReservedPath(trimmed)) return false;
	const segments = trimmed.split('/');
	return segments.every((segment) => isValidSegment(normalizeSegment(segment)));
}

export function getParentPath(path: string): string {
	const normalized = normalizePagePath(path);
	const parts = normalized.split('/');
	return parts.length > 1 ? parts.slice(0, -1).join('/') : '';
}

export function getPathSlug(path: string): string {
	const normalized = normalizePagePath(path);
	const parts = normalized.split('/');
	return parts[parts.length - 1] ?? '';
}

export function formatSegmentLabel(segment: string): string {
	return segment
		.split('-')
		.filter(Boolean)
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1))
		.join(' ');
}

export function buildBreadcrumbs(path: string): BreadcrumbItem[] {
	const normalized = normalizePagePath(path);
	if (!normalized) return [];
	const segments = normalized.split('/');
	return segments.map((segment, index) => ({
		label: formatSegmentLabel(segment),
		path: segments.slice(0, index + 1).join('/'),
		isLast: index === segments.length - 1
	}));
}

export function slugifyTitle(title: string): string {
	return normalizeSegment(title.replace(/[^\p{L}\p{N}\p{M}\s_-]+/gu, ''));
}
