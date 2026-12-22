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
	pre: ['class'],
	span: ['class', 'aria-hidden', 'style'],
	div: [
		'class',
		'data-diagram-type',
		'data-diagram-source',
		'data-diagram-url',
		'data-drawing-id',
		'data-excalidraw-source',
		'data-embed-type',
		'data-kanban-board-id',
		'data-note-id'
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

function sanitizeDataAttributes(attribs: Record<string, string>): Record<string, string> {
	const next = { ...attribs };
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
	return next;
}

const PUBLIC_ASSET_PATH_RE =
	/^\/_api\/assets\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PUBLIC_KROKI_PATH_RE = /^\/_api\/diagrams\/kroki\/[a-z0-9-]+\/[A-Za-z0-9_\-=]+$/;

function isHttpSchemeUrl(raw: string): boolean {
	return /^https?:\/\//i.test(raw);
}

function hasNonHttpScheme(raw: string): boolean {
	return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) && !isHttpSchemeUrl(raw);
}

function normalizePublicPath(raw: string): string | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	if (hasNonHttpScheme(trimmed)) return null;
	if (!isHttpSchemeUrl(trimmed) && (trimmed.startsWith('//') || trimmed.startsWith('\\'))) {
		return null;
	}
	// Reject raw path separators/backslashes and control bytes rather than
	// silently normalizing them into a different route.
	if (trimmed.includes('\\') || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
	let pathname = '';
	try {
		pathname = isHttpSchemeUrl(trimmed)
			? new URL(trimmed).pathname
			: new URL(trimmed, 'https://public.invalid').pathname;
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

function getPublicAssetId(raw: string): string | null {
	const normalized = normalizePublicPath(raw);
	if (!normalized) return null;
	const match = PUBLIC_ASSET_PATH_RE.exec(normalized);
	return match ? normalized.slice('/_api/assets/'.length) : null;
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
}

export function sanitizeRenderedHtml(
	dirtyHtml: string,
	options: SanitizeRenderedHtmlOptions = {}
): string {
	const rewritePublicAsset = (raw: string): string | null => {
		if (!options.publicDocs || !options.workspaceSlug) return null;
		const assetId = getPublicAssetId(raw);
		if (!assetId) return null;
		return `/w/${encodeURIComponent(options.workspaceSlug)}/_assets/${assetId}`;
	};
	return sanitizeHtml(dirtyHtml, {
		parser: {
			lowerCaseAttributeNames: false
		},
		allowedTags: ALLOWED_TAGS,
		allowedAttributes: ALLOWED_ATTRIBUTES,
		allowedSchemes: ['http', 'https', 'mailto'],
		allowedSchemesAppliedToAttributes: ['href', 'src'],
		allowProtocolRelative: false,
		allowedStyles: {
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
				'vertical-align': [/^-?[0-9.]+(em|ex|px|%)$|^(baseline|middle|top|bottom)$/]
			}
		},
		transformTags: {
			div: (tagName, attribs) => ({
				tagName,
				attribs: sanitizeDataAttributes(attribs)
			}),
			a: (tagName, attribs) => {
				const href = (attribs.href ?? '').trim();
				const publicAsset = rewritePublicAsset(href);
				if (publicAsset) {
					return {
						tagName,
						attribs: {
							...attribs,
							href: publicAsset
						}
					};
				}
				if (options.publicDocs && isBlockedInternalPublicPath(href)) {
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
				if (publicAsset) {
					return {
						tagName,
						attribs: {
							...attribs,
							src: publicAsset
						}
					};
				}
				if (options.publicDocs && isBlockedInternalPublicPath(src)) {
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
