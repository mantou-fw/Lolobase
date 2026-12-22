import katex from 'katex';
import sanitizeHtml from 'sanitize-html';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { getServerConfig } from '../config/env.js';
import {
	SAFE_SVG_ATTRIBUTES,
	SAFE_SVG_CAMEL_ATTRIBUTES,
	SAFE_SVG_CAMEL_TAGS,
	SAFE_SVG_TAGS,
	isSafeSvgId,
	isUnsafeSvgAttributeValue,
	sanitizeInlineSvgStyle,
	sanitizeSvgStyleSheet
} from '../../domain/svg/svg-sanitize-policy.js';

const MAX_KROKI_SVG_BYTES = 2_000_000;

export const KROKI_DIAGRAM_TYPES = new Set([
	'plantuml',
	'graphviz',
	'dot',
	'd2',
	'bpmn',
	'c4plantuml',
	'erd',
	'vega',
	'vegalite',
	'wavedrom',
	'nomnoml',
	'ditaa',
	'structurizr',
	'pikchr',
	'svgbob',
	'dbml',
	'blockdiag',
	'seqdiag',
	'actdiag',
	'nwdiag'
]);

const KROKI_TYPE_ALIASES: Record<string, string> = {
	dot: 'graphviz',
	puml: 'plantuml'
};

export function normalizeKrokiType(rawType: string): string | null {
	const cleaned = rawType.trim().toLowerCase();
	const mapped = KROKI_TYPE_ALIASES[cleaned] ?? cleaned;
	return KROKI_DIAGRAM_TYPES.has(mapped) ? mapped : null;
}

export function encodeKrokiPayload(source: string): string {
	const compressed = deflateSync(Buffer.from(source, 'utf8'), { level: 9 });
	return compressed.toString('base64url');
}

export function renderKatexHtml(expression: string, displayMode: boolean): string {
	return katex.renderToString(expression.trim(), {
		displayMode,
		throwOnError: false,
		strict: false,
		output: 'html'
	});
}

const ALLOWED_KROKI_SVG_TAGS = [
	...new Set([
		...SAFE_SVG_TAGS,
		...SAFE_SVG_CAMEL_TAGS.filter((tag) => SAFE_SVG_TAGS.has(tag.toLowerCase()))
	])
];
const ALLOWED_KROKI_SVG_ATTR_NAMES = [
	...new Set([...SAFE_SVG_ATTRIBUTES, ...SAFE_SVG_CAMEL_ATTRIBUTES])
];
const KROKI_DANGEROUS_NON_TEXT_TAGS = [
	'script',
	'textarea',
	'option',
	'xmp',
	'iframe',
	'object',
	'embed',
	'foreignObject',
	'foreignobject',
	'animate',
	'animateTransform',
	'animatemotion',
	'animatetransform',
	'set',
	'use',
	'image',
	'feImage',
	'feimage',
	'audio',
	'video',
	'canvas',
	'link',
	'meta',
	'base',
	'form',
	'input',
	'button',
	'select',
	'template',
	'noscript',
	'math'
];
const KROKI_ALLOWED_ATTRIBUTES: Record<string, string[]> = Object.fromEntries(
	ALLOWED_KROKI_SVG_TAGS.map((tag) => [tag, ALLOWED_KROKI_SVG_ATTR_NAMES])
);
// `style` element is preserved here and its CSS text is scoped/filtered separately.

function sanitizeKrokiAttribs(rawAttribs: Record<string, string>): Record<string, string> {
	const sanitized: Record<string, string> = {};
	for (const [rawName, rawValue] of Object.entries(rawAttribs)) {
		const name = rawName.toLowerCase();
		if (!SAFE_SVG_ATTRIBUTES.has(name) || name.startsWith('on')) continue;
		if (name === 'href' || name === 'xlink:href' || name === 'src') continue;
		if (name === 'style') {
			const style = sanitizeInlineSvgStyle(rawValue ?? '');
			if (style) sanitized[rawName] = style;
			continue;
		}
		if (isUnsafeSvgAttributeValue(name, rawValue ?? '')) continue;
		sanitized[rawName] = rawValue;
	}
	return sanitized;
}

const KROKI_TRANSFORM_TAGS: Record<
	string,
	(tagName: string, attribs: Record<string, string>) => { tagName: string; attribs: Record<string, string> }
> = Object.fromEntries(
	ALLOWED_KROKI_SVG_TAGS.map((tag) => [
		tag,
		(tagName: string, attribs: Record<string, string>) => ({
			tagName,
			attribs: sanitizeKrokiAttribs(attribs)
		})
	])
);

/** Strict server-side allowlist sanitizer for untrusted Kroki SVG output. */
export function sanitizeKrokiSvg(rawSvg: string): string {
	if (!rawSvg || rawSvg.length > MAX_KROKI_SVG_BYTES) return '';
	const sanitized = sanitizeHtml(rawSvg, {
		parser: { lowerCaseAttributeNames: false },
		allowedTags: ALLOWED_KROKI_SVG_TAGS,
		allowedAttributes: KROKI_ALLOWED_ATTRIBUTES,
		allowedSchemes: [],
		allowProtocolRelative: false,
		allowVulnerableTags: true,
		disallowedTagsMode: 'discard',
		nonTextTags: KROKI_DANGEROUS_NON_TEXT_TAGS,
		transformTags: KROKI_TRANSFORM_TAGS
	});
	const rootMatch = /^(\s*)(<svg\b[^>]*>)/i.exec(sanitized);
	if (!rootMatch) return '';
	const [fullMatch, leadingWhitespace, rootTag] = rootMatch;
	const rawRootId = /\sid\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(rootTag);
	const originalId = rawRootId?.[1] ?? rawRootId?.[2] ?? '';
	const originalScopeId = originalId && isSafeSvgId(originalId) ? originalId : '';
	const scopeId = `kroki-svg-${createHash('sha256').update(sanitized).digest('hex').slice(0, 16)}`;
	const withoutId = rootTag.replace(/\sid\s*=\s*(?:"[^"]*"|'[^']*')/i, '');
	const scopedTag = /\/\s*>$/.test(withoutId)
		? withoutId.replace(/\/\s*>$/, ` id="${scopeId}" />`)
		: withoutId.replace(/>$/, ` id="${scopeId}">`);
	const withRootScope =
		sanitized.slice(0, rootMatch.index) +
		leadingWhitespace +
		scopedTag +
		sanitized.slice(rootMatch.index + fullMatch.length);
	const withSafeStyles = withRootScope.replace(
		/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi,
		(_match, css: string) => {
			const safeCss = sanitizeSvgStyleSheet(css, {
				scopeId,
				originalScopeId
			});
			return safeCss ? `<style>${safeCss}</style>` : '';
		}
	);
	if (/<\/?style\b/i.test(withSafeStyles.replace(/<style>[\s\S]*?<\/style>/gi, ''))) {
		return '';
	}
	return /^\s*<svg\b/i.test(withSafeStyles) ? withSafeStyles : '';
}

export async function fetchKrokiSvg(diagramType: string, encodedPayload: string): Promise<string> {
	const normalizedType = normalizeKrokiType(diagramType);
	if (!normalizedType) {
		throw new Error(`Unsupported diagram type: ${diagramType}`);
	}
	if (!/^[A-Za-z0-9_=-]{1,32000}$/.test(encodedPayload)) {
		throw new Error('Invalid encoded diagram payload');
	}

	const { krokiUrl } = getServerConfig();
	const endpoint = `${krokiUrl}/${normalizedType}/svg/${encodedPayload}`;
	const response = await fetch(endpoint, {
		headers: { Accept: 'image/svg+xml' },
		signal: AbortSignal.timeout(10_000)
	});

	if (!response.ok) {
		throw new Error(`Diagram renderer returned HTTP ${response.status}`);
	}
	const contentLength = Number.parseInt(response.headers.get('content-length') ?? '', 10);
	if (Number.isFinite(contentLength) && contentLength > MAX_KROKI_SVG_BYTES) {
		throw new Error('Diagram renderer response is too large');
	}

	const chunks: Uint8Array[] = [];
	let total = 0;
	if (response.body) {
		const reader = response.body.getReader();
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength;
			if (total > MAX_KROKI_SVG_BYTES) {
				await reader.cancel().catch(() => undefined);
				throw new Error('Diagram renderer response is too large');
			}
			chunks.push(value);
		}
	} else {
		const raw = await response.text();
		if (Buffer.byteLength(raw, 'utf8') > MAX_KROKI_SVG_BYTES) {
			throw new Error('Diagram renderer response is too large');
		}
		chunks.push(Buffer.from(raw, 'utf8'));
	}
	const svg = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
	const sanitized = sanitizeKrokiSvg(svg);
	if (!sanitized) throw new Error('Diagram renderer returned an invalid SVG document');
	return sanitized;
}
