import { isReservedPath, normalizePagePath } from './page-path.js';

const WIKI_LINK_RE = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g;
const MARKDOWN_LINK_RE = /(?<!!)\[[^\]]+\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const CODE_SEGMENT_RE = /(```[\s\S]*?```|`[^`\n]+`)/g;

function stripCodeSegments(markdown: string): string {
	return markdown.replace(CODE_SEGMENT_RE, '');
}

function toInternalPagePath(rawTarget: string): string | null {
	const trimmed = rawTarget.trim();
	if (!trimmed) return null;
	if (/^(https?:|mailto:|tel:|#|data:|javascript:)/i.test(trimmed)) return null;
	const withoutFragment = trimmed.split('#')[0]?.split('?')[0] ?? '';
	if (!withoutFragment) return null;
	if (withoutFragment.startsWith('/_')) return null;
	const normalized = normalizePagePath(withoutFragment);
	if (!normalized || isReservedPath(normalized)) return null;
	return normalized;
}

function replaceWikiLinksInPlainText(segment: string, basePrefix = ''): string {
	return segment.replace(WIKI_LINK_RE, (full, rawTarget: string, customLabel?: string) => {
		const normalized = toInternalPagePath(rawTarget);
		if (!normalized) return full;
		const label = customLabel?.trim() || rawTarget.trim();
		const prefix = basePrefix.replace(/\/+$/, '');
		return `[${label}](${prefix}/${normalized})`;
	});
}

export function extractInternalLinks(markdown: string): string[] {
	const source = stripCodeSegments(markdown);
	const targets = new Set<string>();

	for (const match of source.matchAll(WIKI_LINK_RE)) {
		const path = toInternalPagePath(match[1] ?? '');
		if (path) targets.add(path);
	}

	for (const match of source.matchAll(MARKDOWN_LINK_RE)) {
		const href = match[1] ?? '';
		if (!href.startsWith('/')) continue;
		const path = toInternalPagePath(href);
		if (path) targets.add(path);
	}

	return [...targets];
}

export function rewriteWikiLinksToMarkdown(markdown: string, basePrefix = ''): string {
	const parts = markdown.split(CODE_SEGMENT_RE);
	return parts
		.map((part, index) =>
			index % 2 === 1 ? part : replaceWikiLinksInPlainText(part, basePrefix)
		)
		.join('');
}
