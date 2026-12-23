import sanitizeHtml from 'sanitize-html';

const ALLOWED_TAGS = [
	'h1',
	'h2',
	'h3',
	'h4',
	'h5',
	'h6',
	'p',
	'br',
	'hr',
	'blockquote',
	'pre',
	'code',
	'ul',
	'ol',
	'li',
	'strong',
	'em',
	'del',
	's',
	'a',
	'img',
	'table',
	'thead',
	'tbody',
	'tr',
	'th',
	'td',
	'span',
	'div',
	'input',
	'details',
	'summary',
	'sup',
	'sub',
	'kbd',
	'mark',
	'svg',
	'path',
	'line',
	'rect',
	'circle',
	'g'
];

const ALLOWED_ATTRIBUTES: sanitizeHtml.IOptions['allowedAttributes'] = {
	a: ['href', 'title', 'target', 'rel', 'class'],
	img: ['src', 'alt', 'title', 'width', 'height', 'loading', 'class'],
	code: ['class'],
	pre: [
		'class',
		'style',
		'aria-label',
		'data-language',
		'data-themes',
		'data-line-numbers',
		'data-wrap',
		'data-diff',
		'data-highlighted-lines'
	],
	span: ['class', 'aria-hidden', 'style', 'data-line'],
	div: [
		'class',
		'role',
		'data-code-block',
		'data-language',
		'data-title',
		'data-expandable',
		'data-diagram-type',
		'data-diagram-source',
		'data-diagram-url',
		'data-drawing-id',
		'data-excalidraw-source',
		'data-embed-type',
		'data-kanban-board-id',
		'data-note-id',
		'data-mdx-tabs',
		'data-mdx-tab-label',
		'data-mdx-code-group',
		'data-mdx-code-group-title'
	],
	table: ['class'],
	details: ['class', 'open'],
	summary: ['class'],
	h1: ['id'],
	h2: ['id'],
	h3: ['id'],
	h4: ['id'],
	h5: ['id'],
	h6: ['id'],
	th: ['align'],
	td: ['align'],
	input: ['type', 'checked', 'disabled'],
	svg: ['xmlns', 'width', 'height', 'viewBox', 'preserveAspectRatio', 'class'],
	path: ['d', 'fill', 'stroke', 'stroke-width'],
	line: ['x1', 'y1', 'x2', 'y2', 'stroke', 'stroke-width'],
	rect: ['x', 'y', 'width', 'height', 'fill', 'stroke'],
	circle: ['cx', 'cy', 'r', 'fill', 'stroke'],
	g: ['fill', 'stroke', 'transform']
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const KROKI_URL_RE = /^\/_api\/diagrams\/kroki\/[a-z0-9-]+\/[A-Za-z0-9_\-=]+$/;
const SAFE_TOKEN_RE = /^[a-z0-9-]{1,32}$/;

// Shiki dual-theme output may only carry CSS custom properties with hex colors.
const SHIKI_COLOR_RE = /^#[0-9a-f]{3,8}$/i;
const SHIKI_STYLE_PROPERTIES: Record<string, RegExp[]> = {
	'--shiki-light': [SHIKI_COLOR_RE],
	'--shiki-dark': [SHIKI_COLOR_RE],
	'--shiki-light-bg': [SHIKI_COLOR_RE],
	'--shiki-dark-bg': [SHIKI_COLOR_RE]
};
const SAFE_LANGUAGE_RE = /^[a-z0-9+#._-]{1,32}$/;
const HIGHLIGHTED_LINES_RE = /^\d{1,6}(?:,\d{1,6}){0,4999}$/;
// Only inert structural roles emitted by the markdown component pipeline.
const SAFE_DIV_ROLES = new Set(['tabpanel', 'tablist', 'tab', 'group', 'region', 'note']);

function sanitizeShortLabel(raw: string): string {
	const normalized = raw
		.replace(/[\u0000-\u001f\u007f]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	return [...normalized].slice(0, 200).join('');
}

function sanitizeDataAttributes(attribs: Record<string, string>): Record<string, string> {
	const next = { ...attribs };
	if (next.role !== undefined && !SAFE_DIV_ROLES.has(next.role.trim().toLowerCase())) {
		delete next.role;
	}
	for (const key of ['data-mdx-tabs', 'data-mdx-code-group']) {
		if (next[key] !== undefined && next[key] !== 'true') delete next[key];
	}
	for (const key of ['data-mdx-tab-label', 'data-mdx-code-group-title']) {
		if (next[key] === undefined) continue;
		const label = sanitizeShortLabel(next[key]!);
		if (!label) delete next[key];
		else next[key] = label;
	}
	const uuidAttrs = ['data-drawing-id', 'data-kanban-board-id', 'data-note-id'];
	for (const key of uuidAttrs) {
		if (next[key] !== undefined && !UUID_RE.test(next[key]!.trim())) delete next[key];
	}
	for (const key of ['data-excalidraw-source', 'data-diagram-source']) {
		if (next[key] !== undefined) {
			const value = next[key]!.trim();
			if (!value || value.length > 100_000 || !BASE64_RE.test(value)) delete next[key];
		}
	}
	if (next['data-diagram-url'] !== undefined && !KROKI_URL_RE.test(next['data-diagram-url']!.trim())) {
		delete next['data-diagram-url'];
	}
	if (next['data-diagram-type'] !== undefined && !SAFE_TOKEN_RE.test(next['data-diagram-type']!.trim())) {
		delete next['data-diagram-type'];
	}
	if (next['data-embed-type'] !== undefined && !SAFE_TOKEN_RE.test(next['data-embed-type']!.trim())) {
		delete next['data-embed-type'];
	}
	if (next['data-code-block'] !== undefined && next['data-code-block'] !== 'true') {
		delete next['data-code-block'];
	}
	if (next['data-language'] !== undefined && !SAFE_LANGUAGE_RE.test(next['data-language']!.trim())) {
		delete next['data-language'];
	}
	if (next['data-expandable'] !== undefined && next['data-expandable'] !== 'true') {
		delete next['data-expandable'];
	}
	if (next['data-title'] !== undefined) {
		const title = next['data-title']!.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
		if (!title || title.length > 200) delete next['data-title'];
		else next['data-title'] = title;
	}
	return next;
}

function sanitizeCodeBlockAttributes(attribs: Record<string, string>): Record<string, string> {
	const next = { ...attribs };
	if (next['data-language'] !== undefined && !SAFE_LANGUAGE_RE.test(next['data-language']!.trim())) {
		delete next['data-language'];
	}
	if (
		next['data-themes'] !== undefined &&
		next['data-themes'] !== 'github-light github-dark'
	) {
		delete next['data-themes'];
	}
	for (const key of ['data-line-numbers', 'data-wrap', 'data-diff']) {
		if (next[key] !== undefined && next[key] !== 'true') delete next[key];
	}
	if (
		next['data-highlighted-lines'] !== undefined &&
		!HIGHLIGHTED_LINES_RE.test(next['data-highlighted-lines']!.trim())
	) {
		delete next['data-highlighted-lines'];
	}
	if (next['aria-label'] !== undefined) {
		const label = next['aria-label']!.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
		if (!label || label.length > 220) delete next['aria-label'];
		else next['aria-label'] = label;
	}
	return next;
}

const PUBLIC_ASSET_PATH_RE =
	/^\/_api\/assets\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PUBLIC_KROKI_PATH_RE = /^\/_api\/diagrams\/kroki\/[a-z0-9-]+\/[A-Za-z0-9_\-=]+$/;

function isWellFormedHttpSchemeUrl(raw: string): boolean {
	return /^https?:\/\//i.test(raw);
}

function hasHttpScheme(raw: string): boolean {
	return /^https?:/i.test(raw);
}

function hasNonHttpScheme(raw: string): boolean {
	return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) && !hasHttpScheme(raw);
}

export function isMalformedHttpSchemeUrl(raw: string): boolean {
	const stripped = raw.replace(/^[\u0000-\u001f\u007f\s]+/, '').trim();
	return hasHttpScheme(stripped) && !isWellFormedHttpSchemeUrl(stripped);
}

function normalizePublicPath(raw: string): string | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	if (hasNonHttpScheme(trimmed)) return null;
	// Malformed single-slash/colon HTTP(S) forms such as https:/_edit must not
	// be treated as non-HTTP schemes and kept clickable; fail closed instead.
	if (hasHttpScheme(trimmed) && !isWellFormedHttpSchemeUrl(trimmed)) return null;
	if (!hasHttpScheme(trimmed) && (trimmed.startsWith('//') || trimmed.startsWith('\\'))) {
		return null;
	}
	// Reject raw path separators/backslashes and control bytes rather than
	// silently normalizing them into a different route.
	if (trimmed.includes('\\') || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
	let pathname = '';
	try {
		pathname = new URL(trimmed, 'https://public.invalid').pathname;
	} catch {
		return null;
	}
	if (/%2f|%5c/i.test(pathname) || pathname.includes('\\')) return null;
	for (let pass = 0; pass < 4; pass += 1) {
		let decoded: string;
		try {
			decoded = decodeURIComponent(pathname);
		} catch {
			return null;
		}
		if (decoded === pathname) break;
		if (
			decoded.startsWith('//') ||
			decoded.includes('\\') ||
			/%2f|%5c/i.test(decoded) ||
			/[\u0000-\u001f\u007f]/.test(decoded)
		) {
			return null;
		}
		try {
			pathname = new URL(decoded, 'https://public.invalid').pathname;
		} catch {
			return null;
		}
	}
	if (pathname.startsWith('//') || pathname.includes('\\') || /[\u0000-\u001f\u007f]/.test(pathname)) {
		return null;
	}
	return pathname;
}

function isAllowedPublicInternalPath(pathname: string): boolean {
	return PUBLIC_ASSET_PATH_RE.test(pathname) || PUBLIC_KROKI_PATH_RE.test(pathname);
}

function normalizeSiteOrigin(raw?: string): string {
	if (!raw?.trim()) return '';
	try {
		const parsed = new URL(raw.trim());
		if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
		return parsed.origin;
	} catch {
		return '';
	}
}

function isLocalReferenceUrl(raw: string, siteOrigin?: string): boolean {
	const trimmed = raw.trim();
	if (!trimmed || hasNonHttpScheme(trimmed)) return false;
	if (hasHttpScheme(trimmed)) {
		if (!isWellFormedHttpSchemeUrl(trimmed)) return false;
		const origin = normalizeSiteOrigin(siteOrigin);
		if (!origin) return false;
		try {
			return new URL(trimmed).origin === origin;
		} catch {
			return false;
		}
	}
	return (
		(trimmed.startsWith('/') && !trimmed.startsWith('//')) ||
		trimmed.startsWith('./') ||
		trimmed.startsWith('../')
	);
}

export interface PublicAssetReference {
	assetId: string;
	suffix: string;
}

/** Parse a root-relative, simple relative, or same-origin absolute public asset URL, preserving query/hash. */
export function parsePublicAssetReference(
	raw: string,
	options: { siteOrigin?: string } = {}
): PublicAssetReference | null {
	const trimmed = raw.trim();
	if (!trimmed || hasNonHttpScheme(trimmed)) return null;
	if (!isLocalReferenceUrl(trimmed, options.siteOrigin)) return null;
	const normalizedPath = normalizePublicPath(trimmed);
	if (!normalizedPath) return null;
	const match = PUBLIC_ASSET_PATH_RE.exec(normalizedPath);
	if (!match) return null;
	const assetId = normalizedPath.slice('/_api/assets/'.length);
	let suffix = '';
	if (hasHttpScheme(trimmed)) {
		try {
			const parsed = new URL(trimmed);
			suffix = `${parsed.search}${parsed.hash}`;
		} catch {
			return null;
		}
	} else {
		try {
			const parsed = new URL(trimmed, 'https://public.invalid');
			suffix = `${parsed.search}${parsed.hash}`;
		} catch {
			return null;
		}
	}
	if (/[\u0000-\u001f\u007f]/.test(suffix)) return null;
	return { assetId, suffix };
}

export function buildPublicAssetPath(
	workspaceSlug: string,
	assetId: string,
	suffix = ''
): string {
	return `/w/${encodeURIComponent(workspaceSlug)}/_assets/${assetId}${suffix}`;
}

function decodeHtmlEntitiesOnce(value: string): string {
	return value
		.replace(/&#(x?)([0-9a-f]+);/gi, (match, hex: string, digits: string) => {
			const code = Number.parseInt(digits, hex ? 16 : 10);
			return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
				? String.fromCodePoint(code)
				: match;
		})
		.replace(/&amp;/gi, '&')
		.replace(/&quot;/gi, '"')
		.replace(/&apos;/gi, "'")
		.replace(/&lt;/gi, '<')
		.replace(/&gt;/gi, '>');
}

interface ParsedHtmlTag {
	tagName: string;
	attrs: Map<string, string>;
}

/** Minimal tag/attribute tokenizer that respects quoted values and comments. */
function tokenizeHtmlTags(html: string): ParsedHtmlTag[] {
	const tags: ParsedHtmlTag[] = [];
	let index = 0;
	while (index < html.length) {
		const lt = html.indexOf('<', index);
		if (lt < 0) break;
		if (html.startsWith('<!--', lt)) {
			const commentEnd = html.indexOf('-->', lt + 4);
			index = commentEnd < 0 ? html.length : commentEnd + 3;
			continue;
		}
		if (html[lt + 1] === '!' || html[lt + 1] === '?') {
			const declarationEnd = html.indexOf('>', lt + 2);
			index = declarationEnd < 0 ? html.length : declarationEnd + 1;
			continue;
		}
		if (html[lt + 1] === '/') {
			const closeEnd = html.indexOf('>', lt + 2);
			index = closeEnd < 0 ? html.length : closeEnd + 1;
			continue;
		}
		let cursor = lt + 1;
		const nameStart = cursor;
		while (cursor < html.length && /[A-Za-z0-9:-]/.test(html[cursor]!)) cursor += 1;
		const tagName = html.slice(nameStart, cursor).toLowerCase();
		if (!tagName) {
			index = lt + 1;
			continue;
		}
		const attrs = new Map<string, string>();
		while (cursor < html.length) {
			while (cursor < html.length && /\s/.test(html[cursor]!)) cursor += 1;
			if (cursor >= html.length) break;
			if (html[cursor] === '>') {
				cursor += 1;
				break;
			}
			if (html[cursor] === '/') {
				cursor += 1;
				continue;
			}
			const attrNameStart = cursor;
			while (cursor < html.length && !/[\s=/>]/.test(html[cursor]!)) cursor += 1;
			const attrName = html.slice(attrNameStart, cursor).toLowerCase();
			if (!attrName) {
				cursor += 1;
				continue;
			}
			while (cursor < html.length && /\s/.test(html[cursor]!)) cursor += 1;
			let value = '';
			if (html[cursor] === '=') {
				cursor += 1;
				while (cursor < html.length && /\s/.test(html[cursor]!)) cursor += 1;
				const quote = html[cursor];
				if (quote === '"' || quote === "'") {
					cursor += 1;
					const valueStart = cursor;
					while (cursor < html.length && html[cursor] !== quote) cursor += 1;
					value = html.slice(valueStart, cursor);
					if (cursor < html.length) cursor += 1;
				} else {
					const valueStart = cursor;
					while (cursor < html.length && !/[\s>]/.test(html[cursor]!)) cursor += 1;
					value = html.slice(valueStart, cursor);
				}
			}
			if (!attrs.has(attrName)) attrs.set(attrName, value);
		}
		tags.push({ tagName, attrs });
		index = cursor;
	}
	return tags;
}

const REWRITTEN_ASSET_PATH_RE =
	/^\/w\/([^/]+)\/_assets\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** Extract only genuinely rendered <img src>/<a href> public asset references. */
export function extractPublicAssetIdsFromRenderedHtml(
	html: string,
	workspaceSlug: string,
	siteOrigin?: string
): Set<string> {
	const ids = new Set<string>();
	for (const tag of tokenizeHtmlTags(html)) {
		let rawValue: string | undefined;
		if (tag.tagName === 'img') rawValue = tag.attrs.get('src');
		else if (tag.tagName === 'a') rawValue = tag.attrs.get('href');
		if (rawValue === undefined) continue;
		const raw = decodeHtmlEntitiesOnce(rawValue).trim();
		const direct = parsePublicAssetReference(raw, { siteOrigin });
		if (direct) {
			ids.add(direct.assetId);
			continue;
		}
		if (!isLocalReferenceUrl(raw, siteOrigin)) continue;
		const normalizedPath = normalizePublicPath(raw);
		if (!normalizedPath) continue;
		const rewritten = REWRITTEN_ASSET_PATH_RE.exec(normalizedPath);
		if (!rewritten) continue;
		let segmentWorkspace = '';
		try {
			segmentWorkspace = decodeURIComponent(rewritten[1]!);
		} catch {
			continue;
		}
		if (segmentWorkspace === workspaceSlug) ids.add(rewritten[2]!);
	}
	return ids;
}

/**
 * Resolve root-relative/relative/absolute URLs before checking reserved internal
 * routes, so tricks like /docs/../_edit/x, /%5Fedit/x, %2f/%5c encoded paths,
 * backslashes, and absolute same-origin admin URLs are filtered while public
 * asset/Kroki paths remain allowed in public docs.
 */
export function isBlockedInternalPublicPath(raw: string): boolean {
	const trimmed = raw.trim();
	if (!trimmed) return false;
	if (hasNonHttpScheme(trimmed)) return false;
	const normalized = normalizePublicPath(trimmed);
	if (!normalized) return true;
	if (normalized === '/_' || normalized.startsWith('/_')) {
		return !isAllowedPublicInternalPath(normalized);
	}
	return false;
}

export interface SanitizeRenderedHtmlOptions {
	publicDocs?: boolean;
	workspaceSlug?: string;
	siteOrigin?: string;
}

export function sanitizeRenderedHtml(
	dirtyHtml: string,
	options: SanitizeRenderedHtmlOptions = {}
): string {
	const rewritePublicAsset = (
		raw: string
	): { matched: boolean; rewritten: string | null } => {
		if (!options.publicDocs) return { matched: false, rewritten: null };
		const reference = parsePublicAssetReference(raw, { siteOrigin: options.siteOrigin });
		if (!reference) return { matched: false, rewritten: null };
		if (!options.workspaceSlug) return { matched: true, rewritten: null };
		return {
			matched: true,
			rewritten: buildPublicAssetPath(options.workspaceSlug, reference.assetId, reference.suffix)
		};
	};
	return sanitizeHtml(dirtyHtml, {
		parser: {
			lowerCaseAttributeNames: false
		},
		allowedTags: ALLOWED_TAGS,
		allowedAttributes: ALLOWED_ATTRIBUTES,
		allowedSchemes: ['http', 'https', 'mailto', 'tel'],
		allowedSchemesAppliedToAttributes: ['href', 'src'],
		allowProtocolRelative: false,
		allowedStyles: {
			pre: SHIKI_STYLE_PROPERTIES,
			span: {
				height: [/^[0-9.]+(em|ex|px|%)$/],
				width: [/^[0-9.]+(em|ex|px|%)$/],
				top: [/^-?[0-9.]+(em|ex|px|%)$/],
				left: [/^-?[0-9.]+(em|ex|px|%)$/],
				'margin-left': [/^-?[0-9.]+(em|ex|px|%)$/],
				'margin-right': [/^-?[0-9.]+(em|ex|px|%)$/],
				'padding-left': [/^[0-9.]+(em|ex|px|%)$/],
				'padding-right': [/^[0-9.]+(em|ex|px|%)$/],
				'border-bottom-width': [/^[0-9.]+(em|ex|px)$/],
				'vertical-align': [/^-?[0-9.]+(em|ex|px|%)$|^(baseline|middle|top|bottom)$/],
				...SHIKI_STYLE_PROPERTIES
			}
		},
		transformTags: {
			pre: (tagName, attribs) => ({
				tagName,
				attribs: sanitizeCodeBlockAttributes(attribs)
			}),
			div: (tagName, attribs) => ({
				tagName,
				attribs: sanitizeDataAttributes(attribs)
			}),
			a: (tagName, attribs) => {
				const href = (attribs.href ?? '').trim();
				const publicAsset = rewritePublicAsset(href);
				if (publicAsset.matched) {
					if (!publicAsset.rewritten) return { tagName: 'span', attribs: {} };
					return {
						tagName,
						attribs: {
							...attribs,
							href: publicAsset.rewritten
						}
					};
				}
				if (isMalformedHttpSchemeUrl(href) || (options.publicDocs && isBlockedInternalPublicPath(href))) {
					return { tagName: 'span', attribs: {} };
				}
				const isExternal = /^https?:\/\//i.test(href);
				if (!isExternal) return { tagName, attribs };
				return {
					tagName,
					attribs: {
						...attribs,
						target: '_blank',
						rel: 'noopener noreferrer'
					}
				};
			},
			img: (tagName, attribs) => {
				const src = (attribs.src ?? '').trim();
				const publicAsset = rewritePublicAsset(src);
				if (publicAsset.matched) {
					if (!publicAsset.rewritten) {
						return {
							tagName,
							attribs: attribs.alt ? { alt: attribs.alt } : {}
						};
					}
					return {
						tagName,
						attribs: {
							...attribs,
							src: publicAsset.rewritten
						}
					};
				}
				if (
					isMalformedHttpSchemeUrl(src) ||
					(options.publicDocs && isBlockedInternalPublicPath(src))
				) {
					return {
						tagName,
						attribs: attribs.alt ? { alt: attribs.alt } : {}
					};
				}
				return { tagName, attribs };
			},
			input: (tagName, attribs) => {
				if (attribs.type !== 'checkbox') {
					return { tagName: 'span', attribs: {} };
				}
				return {
					tagName,
					attribs: {
						type: 'checkbox',
						disabled: 'disabled',
						...(attribs.checked !== undefined ? { checked: 'checked' } : {})
					}
				};
			}
		}
	});
}
