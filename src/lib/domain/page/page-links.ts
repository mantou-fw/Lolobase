import { isReservedPath, normalizePagePath } from './page-path.js';

export interface TextRange {
	start: number;
	end: number;
}

export interface WikiLinkMatch {
	start: number;
	end: number;
	rawTarget: string;
	label: string | null;
}

type WikiLinkParseResult =
	| { ok: true; end: number; rawTarget: string; label: string | null }
	| { ok: false; resumeAt: number };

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

function parseWikiLinkAt(text: string, open: number, end: number): WikiLinkParseResult {
	const targetStart = open + 2;
	if (targetStart >= end) return { ok: false, resumeAt: end };
	let cursor = targetStart;
	while (cursor < end) {
		const code = text.charCodeAt(cursor);
		if (code === 93) {
			if (cursor + 1 < end && text.charCodeAt(cursor + 1) === 93) {
				const rawTarget = text.slice(targetStart, cursor);
				if (!rawTarget) return { ok: false, resumeAt: Math.min(end, cursor + 2) };
				return { ok: true, end: cursor + 2, rawTarget, label: null };
			}
			return { ok: false, resumeAt: cursor + 1 };
		}
		if (code === 124 || code === 35) break;
		cursor += 1;
	}
	const rawTarget = text.slice(targetStart, cursor);
	if (!rawTarget) return { ok: false, resumeAt: Math.min(end, cursor + 1) };
	if (cursor >= end) return { ok: false, resumeAt: end };
	if (text.charCodeAt(cursor) === 35) {
		cursor += 1;
		const anchorStart = cursor;
		while (cursor < end) {
			const code = text.charCodeAt(cursor);
			if (code === 124 || code === 93) break;
			cursor += 1;
		}
		if (cursor === anchorStart) {
			return { ok: false, resumeAt: Math.min(end, cursor + 1) };
		}
		if (cursor >= end) return { ok: false, resumeAt: end };
		if (text.charCodeAt(cursor) === 93) {
			if (cursor + 1 < end && text.charCodeAt(cursor + 1) === 93) {
				return { ok: true, end: cursor + 2, rawTarget, label: null };
			}
			return { ok: false, resumeAt: cursor + 1 };
		}
	}
	if (cursor < end && text.charCodeAt(cursor) === 124) {
		cursor += 1;
		const labelStart = cursor;
		while (cursor < end && text.charCodeAt(cursor) !== 93) cursor += 1;
		if (cursor >= end) return { ok: false, resumeAt: end };
		if (!(cursor + 1 < end && text.charCodeAt(cursor + 1) === 93)) {
			return { ok: false, resumeAt: cursor + 1 };
		}
		if (cursor === labelStart) return { ok: false, resumeAt: Math.min(end, cursor + 2) };
		return { ok: true, end: cursor + 2, rawTarget, label: text.slice(labelStart, cursor) };
	}
	if (
		cursor < end &&
		text.charCodeAt(cursor) === 93 &&
		cursor + 1 < end &&
		text.charCodeAt(cursor + 1) === 93
	) {
		return { ok: true, end: cursor + 2, rawTarget, label: null };
	}
	return { ok: false, resumeAt: Math.min(end, cursor + 1) };
}

/**
 * Linear index-based wiki-link scanner. Never rescans a rejected tail, so
 * long bracket runs stay O(n).
 */
export function scanWikiLinks(
	text: string,
	start: number,
	end: number,
	onMatch: (match: WikiLinkMatch) => void
): void {
	let cursor = start;
	while (cursor < end) {
		const open = text.indexOf('[[', cursor);
		if (open < 0 || open + 1 >= end) break;
		const parsed = parseWikiLinkAt(text, open, end);
		if (!parsed.ok) {
			cursor = Math.max(open + 2, Math.min(end, parsed.resumeAt));
			continue;
		}
		onMatch({
			start: open,
			end: parsed.end,
			rawTarget: parsed.rawTarget,
			label: parsed.label
		});
		cursor = parsed.end;
	}
}

/**
 * Linear code-mask scanner (backtick/tilde fences and inline code spans).
 * Returns sorted, non-overlapping protected ranges.
 */
function findCodeRanges(markdown: string): TextRange[] {
	const ranges: TextRange[] = [];
	const length = markdown.length;
	let cursor = 0;
	while (cursor < length) {
		const tick = markdown.indexOf('`', cursor);
		const tilde = markdown.indexOf('~', cursor);
		let position = -1;
		if (tick >= 0 && (tilde < 0 || tick < tilde)) position = tick;
		else if (tilde >= 0) position = tilde;
		if (position < 0) break;
		const ch = markdown.charCodeAt(position) === 96 ? '`' : '~';
		let runEnd = position + 1;
		while (runEnd < length && markdown.charCodeAt(runEnd) === ch.charCodeAt(0)) runEnd += 1;
		const runLength = runEnd - position;
		if (ch === '~' && runLength < 3) {
			cursor = runEnd;
			continue;
		}
		if (runLength >= 3) {
			let search = runEnd;
			let closeStart = -1;
			let closeEnd = -1;
			while (search < length) {
				const found = markdown.indexOf(ch, search);
				if (found < 0) break;
				let end = found + 1;
				while (end < length && markdown.charCodeAt(end) === ch.charCodeAt(0)) end += 1;
				if (end - found >= runLength) {
					closeStart = found;
					closeEnd = end;
					break;
				}
				search = end;
			}
			if (closeStart >= 0) {
				ranges.push({ start: position, end: closeEnd });
				cursor = closeEnd;
			} else {
				ranges.push({ start: position, end: length });
				cursor = length;
			}
			continue;
		}
		let search = runEnd;
		let closeStart = -1;
		let closeEnd = -1;
		while (search < length) {
			const newline = markdown.indexOf('\n', search);
			const found = markdown.indexOf('`', search);
			if (found < 0) break;
			if (newline >= 0 && newline < found) break;
			let end = found + 1;
			while (end < length && markdown.charCodeAt(end) === 96) end += 1;
			if (end - found === runLength) {
				closeStart = found;
				closeEnd = end;
				break;
			}
			search = end;
		}
		if (closeStart >= 0) {
			ranges.push({ start: position, end: closeEnd });
			cursor = closeEnd;
		} else {
			cursor = runEnd;
		}
	}
	return ranges;
}

function replaceWikiLinksInPlainText(segment: string, basePrefix = ''): string {
	if (!segment.includes('[[')) return segment;
	const prefix = basePrefix.replace(/\/+$/, '');
	let output = '';
	let cursor = 0;
	scanWikiLinks(segment, 0, segment.length, (match) => {
		output += segment.slice(cursor, match.start);
		const normalized = toInternalPagePath(match.rawTarget);
		if (normalized) {
			const label = match.label?.trim() || match.rawTarget.trim();
			output += `[${label}](${prefix}/${normalized})`;
		} else {
			output += segment.slice(match.start, match.end);
		}
		cursor = match.end;
	});
	output += segment.slice(cursor);
	return output;
}

function scanMarkdownInternalLinks(
	text: string,
	start: number,
	end: number,
	onHref: (href: string) => void
): void {
	let cursor = start;
	while (cursor < end) {
		const open = text.indexOf('[', cursor);
		if (open < 0 || open >= end) break;
		if (open > 0 && text.charCodeAt(open - 1) === 33) {
			cursor = open + 1;
			continue;
		}
		if (open + 1 >= end || text.charCodeAt(open + 1) === 93) {
			cursor = open + 1;
			continue;
		}
		const close = text.indexOf(']', open + 1);
		if (close < 0 || close >= end) break;
		if (close + 1 >= end || text.charCodeAt(close + 1) !== 40) {
			cursor = close + 1;
			continue;
		}
		const hrefStart = close + 2;
		if (hrefStart >= end) break;
		let hrefEnd = hrefStart;
		while (hrefEnd < end) {
			const code = text.charCodeAt(hrefEnd);
			if (code === 41 || code === 32 || code === 9 || code === 10 || code === 13) break;
			hrefEnd += 1;
		}
		if (hrefEnd > hrefStart) onHref(text.slice(hrefStart, hrefEnd));
		cursor =
			hrefEnd < end && text.charCodeAt(hrefEnd) === 41 ? hrefEnd + 1 : Math.max(close + 1, hrefEnd);
	}
}

function forEachUnprotectedSegment(
	markdown: string,
	callback: (start: number, end: number) => void
): void {
	const ranges = findCodeRanges(markdown);
	let cursor = 0;
	for (const range of ranges) {
		if (range.start > cursor) callback(cursor, range.start);
		cursor = Math.max(cursor, range.end);
	}
	if (cursor < markdown.length) callback(cursor, markdown.length);
}

export function extractInternalLinks(markdown: string): string[] {
	if (!markdown.includes('[')) return [];
	const targets = new Set<string>();
	forEachUnprotectedSegment(markdown, (start, end) => {
		scanWikiLinks(markdown, start, end, (match) => {
			const path = toInternalPagePath(match.rawTarget);
			if (path) targets.add(path);
		});
		scanMarkdownInternalLinks(markdown, start, end, (href) => {
			if (!href.startsWith('/')) return;
			const path = toInternalPagePath(href);
			if (path) targets.add(path);
		});
	});
	return [...targets];
}

export function rewriteWikiLinksToMarkdownWithRanges(
	markdown: string,
	basePrefix = '',
	protectedRanges?: readonly TextRange[]
): { markdown: string; protectedRanges: TextRange[] } {
	const ranges = protectedRanges ?? findCodeRanges(markdown);
	if (!markdown.includes('[[')) {
		return {
			markdown,
			protectedRanges: ranges.map((range) => ({ start: range.start, end: range.end }))
		};
	}
	let output = '';
	let cursor = 0;
	const mapped: TextRange[] = [];
	for (const range of ranges) {
		const start = Math.max(cursor, Math.min(markdown.length, range.start));
		const end = Math.max(start, Math.min(markdown.length, range.end));
		if (start > cursor) {
			output += replaceWikiLinksInPlainText(markdown.slice(cursor, start), basePrefix);
		}
		if (end > start) {
			const mappedStart = output.length;
			output += markdown.slice(start, end);
			mapped.push({ start: mappedStart, end: output.length });
			cursor = end;
		}
	}
	if (cursor < markdown.length) {
		output += replaceWikiLinksInPlainText(markdown.slice(cursor), basePrefix);
	}
	return { markdown: output, protectedRanges: mapped };
}

export function rewriteWikiLinksToMarkdown(markdown: string, basePrefix = ''): string {
	return rewriteWikiLinksToMarkdownWithRanges(markdown, basePrefix).markdown;
}
