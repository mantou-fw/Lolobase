export const SAFE_SVG_TAGS = new Set([
	'svg',
	'g',
	'path',
	'rect',
	'circle',
	'ellipse',
	'line',
	'polyline',
	'polygon',
	'text',
	'tspan',
	'defs',
	'marker',
	'title',
	'desc',
	'clippath',
	'lineargradient',
	'radialgradient',
	'stop',
	'style'
]);

export const SAFE_SVG_ATTRIBUTES = new Set([
	'xmlns',
	'xmlns:xlink',
	'viewbox',
	'width',
	'height',
	'x',
	'y',
	'x1',
	'y1',
	'x2',
	'y2',
	'cx',
	'cy',
	'r',
	'rx',
	'ry',
	'd',
	'points',
	'fill',
	'fill-opacity',
	'fill-rule',
	'stroke',
	'stroke-width',
	'stroke-linecap',
	'stroke-linejoin',
	'stroke-dasharray',
	'stroke-dashoffset',
	'stroke-miterlimit',
	'stroke-opacity',
	'opacity',
	'font-size',
	'font-family',
	'font-weight',
	'font-style',
	'font-variant',
	'letter-spacing',
	'word-spacing',
	'text-anchor',
	'dominant-baseline',
	'alignment-baseline',
	'dx',
	'dy',
	'transform',
	'marker-start',
	'marker-mid',
	'marker-end',
	'refx',
	'refy',
	'markerwidth',
	'markerheight',
	'orient',
	'preserveaspectratio',
	'id',
	'class',
	'style',
	'role',
	'aria-roledescription',
	'aria-label',
	'aria-hidden',
	'clip-path',
	'stop-color',
	'stop-opacity',
	'offset'
]);

const SAFE_ID_RE = /^[A-Za-z0-9_:-]{1,128}$/;
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const SAFE_ID_URL_RE = /^url\(\s*#[A-Za-z0-9_:-]+\s*\)$/i;
const SAFE_PAINT_RE =
	/^(?:none|transparent|currentcolor|context-fill|context-stroke|inherit|initial|unset|#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/+-]+\)|[a-z]{3,24})$/i;
const PAINT_ATTRIBUTES = new Set([
	'fill',
	'stroke',
	'stop-color',
	'color',
	'flood-color',
	'lighting-color'
]);
const URL_REF_ATTRIBUTES = new Set(['marker-start', 'marker-mid', 'marker-end', 'clip-path']);

export function isUnsafeSvgAttributeValue(name: string, rawValue: string): boolean {
	const value = rawValue.trim();
	if (!value) return false;
	if (CONTROL_RE.test(value)) return true;
	const compact = value.replace(/\s+/g, '').toLowerCase();
	if (
		compact.includes('javascript:') ||
		compact.includes('vbscript:') ||
		compact.includes('data:') ||
		compact.includes('expression(')
	) {
		return true;
	}
	if (value.includes('url(') || value.includes('URL(')) {
		if (!SAFE_ID_URL_RE.test(value)) return true;
	}
	if (PAINT_ATTRIBUTES.has(name)) {
		if (!SAFE_PAINT_RE.test(value) && !SAFE_ID_URL_RE.test(value)) return true;
	}
	if (URL_REF_ATTRIBUTES.has(name)) {
		if (!/^none$/i.test(value) && !SAFE_ID_URL_RE.test(value)) return true;
	}
	if (name === 'id') return !SAFE_ID_RE.test(value);
	if (name === 'class') return value.length > 512 || /[<>"']/.test(value);
	return false;
}

const CSS_PROPERTY_RE = /^[a-z][a-z0-9-]*$/;
const SAFE_LENGTH_RE =
	/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:px|em|rem|ex|ch|pt|pc|in|cm|mm|q|vw|vh|vmin|vmax|%)?$/i;
const SAFE_COLOR_FUNCTION_RE = /^(?:rgb|rgba|hsl|hsla)\(\s*[-+0-9.,%\s/]+\s*\)$/i;
const SAFE_HEX_RE = /^#[0-9a-f]{3,8}$/i;
const SAFE_NAMED_COLOR_RE = /^[a-z]{3,24}$/i;
const CSS_GLOBAL_KEYWORDS = new Set(['inherit', 'initial', 'unset']);

const SAFE_CSS_PROPERTIES = new Set([
	'fill',
	'fill-opacity',
	'fill-rule',
	'stroke',
	'stroke-width',
	'stroke-opacity',
	'stroke-linecap',
	'stroke-linejoin',
	'stroke-dasharray',
	'stroke-dashoffset',
	'stroke-miterlimit',
	'color',
	'font-family',
	'font-size',
	'font-weight',
	'font-style',
	'font-variant',
	'letter-spacing',
	'word-spacing',
	'opacity',
	'text-anchor',
	'dominant-baseline',
	'alignment-baseline',
	'shape-rendering',
	'text-rendering',
	'stop-color',
	'stop-opacity',
	'marker-start',
	'marker-mid',
	'marker-end',
	'clip-path',
	'visibility',
	'display',
	'vector-effect',
	'paint-order'
]);

function rejectUnsafeCssValue(rawValue: string): string | null {
	const value = rawValue.trim();
	if (!value || value.length > 300) return null;
	if (/[\u0000-\u001f\u007f<>{};@\\]/.test(value)) return null;
	if (/\/\*|\*\/|!/.test(value)) return null;
	const compact = value.replace(/\s+/g, '').toLowerCase();
	if (
		compact.includes('javascript:') ||
		compact.includes('vbscript:') ||
		compact.includes('data:') ||
		compact.includes('expression(') ||
		compact.includes('behavior') ||
		compact.includes('-moz-binding') ||
		compact.includes('@import')
	) {
		return null;
	}
	if (/url\(/i.test(value)) {
		const urls = [...value.matchAll(/url\(\s*([^)]*)\)/gi)];
		if (urls.length === 0) return null;
		if (urls.some((match) => !/^#[A-Za-z0-9_:-]+$/.test((match[1] ?? '').trim()))) return null;
		if (/url\(/i.test(value.replace(/url\(\s*#[A-Za-z0-9_:-]+\s*\)/gi, ''))) return null;
	}
	return value;
}

function isSafeCssColor(value: string): boolean {
	if (CSS_GLOBAL_KEYWORDS.has(value.toLowerCase())) return true;
	return (
		SAFE_HEX_RE.test(value) ||
		SAFE_COLOR_FUNCTION_RE.test(value) ||
		SAFE_NAMED_COLOR_RE.test(value) ||
		SAFE_ID_URL_RE.test(value)
	);
}

function isSafeCssLength(value: string, allowZero = true): boolean {
	if (value === '0' && allowZero) return true;
	return SAFE_LENGTH_RE.test(value);
}

function isSafeCssNumberOrPercent(value: string): boolean {
	if (!/^(?:0|1|0?\.\d+|[1-9]\d?%|100%)$/.test(value)) return false;
	if (value.endsWith('%')) return Number.parseFloat(value) <= 100;
	return Number.parseFloat(value) <= 1;
}

function isSafeFontFamily(value: string): boolean {
	const parts = value.split(',').map((part) => part.trim());
	if (parts.length === 0 || parts.length > 12) return false;
	return parts.every(
		(part) =>
			/^"(?:[A-Za-z0-9 _.,'+-]){1,80}"$/.test(part) ||
			/^'(?:[A-Za-z0-9 _.,"+-]){1,80}'$/.test(part) ||
			/^[A-Za-z][A-Za-z0-9 _-]{0,60}$/.test(part)
	);
}

function isSafeCssValue(property: string, rawValue: string): boolean {
	const value = rejectUnsafeCssValue(rawValue);
	if (value === null) return false;
	const lower = value.toLowerCase();
	if (CSS_GLOBAL_KEYWORDS.has(lower)) return true;

	if (['fill', 'stroke', 'stop-color', 'color'].includes(property)) {
		return isSafeCssColor(value);
	}
	if (['fill-opacity', 'stroke-opacity', 'opacity', 'stop-opacity'].includes(property)) {
		return isSafeCssNumberOrPercent(value);
	}
	if (property === 'fill-rule') return /^(?:nonzero|evenodd)$/i.test(value);
	if (property === 'stroke-linecap') return /^(?:butt|round|square)$/i.test(value);
	if (property === 'stroke-linejoin') return /^(?:miter|round|bevel|arcs|miter-clip)$/i.test(value);
	if (property === 'stroke-dasharray') {
		if (/^none$/i.test(value)) return true;
		return value.split(/[\s,]+/).every((part) => isSafeCssLength(part));
	}
	if (['stroke-width', 'stroke-dashoffset', 'stroke-miterlimit'].includes(property)) {
		return isSafeCssLength(value);
	}
	if (property === 'font-family') return isSafeFontFamily(value);
	if (property === 'font-size') {
		return (
			isSafeCssLength(value) ||
			/^(?:xx-small|x-small|small|medium|large|x-large|xx-large|smaller|larger)$/i.test(value)
		);
	}
	if (property === 'font-weight') {
		return (
			/^(?:normal|bold|bolder|lighter)$/i.test(value) ||
			/^(?:[1-9]00|[1-9]\d{2}|1000)$/.test(value)
		);
	}
	if (property === 'font-style') return /^(?:normal|italic|oblique)$/i.test(value);
	if (property === 'font-variant') return /^(?:normal|small-caps)$/i.test(value);
	if (property === 'letter-spacing' || property === 'word-spacing') {
		return /^normal$/i.test(value) || isSafeCssLength(value);
	}
	if (property === 'text-anchor') return /^(?:start|middle|end)$/i.test(value);
	if (property === 'dominant-baseline' || property === 'alignment-baseline') {
		return /^(?:auto|baseline|alphabetic|ideographic|mathematical|central|middle|hanging|text-before-edge|text-after-edge|text-top|text-bottom)$/i.test(
			value
		);
	}
	if (property === 'shape-rendering') {
		return /^(?:auto|optimizeSpeed|crispEdges|geometricPrecision)$/i.test(value);
	}
	if (property === 'text-rendering') {
		return /^(?:auto|optimizeSpeed|optimizeLegibility|geometricPrecision)$/i.test(value);
	}
	if (['marker-start', 'marker-mid', 'marker-end', 'clip-path'].includes(property)) {
		return /^none$/i.test(value) || SAFE_ID_URL_RE.test(value);
	}
	if (property === 'visibility') return /^(?:visible|hidden|collapse)$/i.test(value);
	if (property === 'display') return /^(?:inline|inline-block|block|none)$/i.test(value);
	if (property === 'vector-effect') return /^(?:none|non-scaling-stroke)$/i.test(value);
	if (property === 'paint-order') {
		return /^(?:normal|fill|stroke|markers)(?:\s+(?:fill|stroke|markers))*$/i.test(value);
	}
	return false;
}

/** Sanitize an inline SVG style declaration list; returns '' when nothing is safe. */
export function sanitizeInlineSvgStyle(rawStyle: string): string {
	if (!rawStyle || rawStyle.length > 20_000) return '';
	if (/[<>{}]/.test(rawStyle)) return '';
	const safe: string[] = [];
	for (const rawDeclaration of rawStyle.split(';')) {
		const declaration = rawDeclaration.trim();
		if (!declaration) continue;
		const colon = declaration.indexOf(':');
		if (colon <= 0) continue;
		const property = declaration.slice(0, colon).trim().toLowerCase();
		const value = declaration.slice(colon + 1).trim();
		if (!CSS_PROPERTY_RE.test(property) || !SAFE_CSS_PROPERTIES.has(property)) continue;
		if (!isSafeCssValue(property, value)) continue;
		safe.push(`${property}: ${value.replace(/\s+/g, ' ')}`);
	}
	return safe.join('; ');
}

function isSafeCssSelector(selector: string): boolean {
	if (!selector || selector.length > 600) return false;
	if (/[<>{};@\\"'()[\]]/.test(selector)) return false;
	if (/(?:url|expression|javascript|behavior)/i.test(selector)) return false;
	return /^[A-Za-z0-9#._,:*+\- \t\r\n]+$/.test(selector);
}

function skipAtRule(css: string, start: number): number {
	let index = start;
	let depth = 0;
	while (index < css.length) {
		const char = css[index];
		if (char === '{') {
			depth += 1;
			index += 1;
			continue;
		}
		if (char === '}') {
			if (depth === 0) return index + 1;
			depth -= 1;
			index += 1;
			if (depth === 0) return index;
			continue;
		}
		if (char === ';' && depth === 0) return index + 1;
		index += 1;
	}
	return index;
}

/** Strictly allowlist simple SVG stylesheet rules and presentation declarations. */
export function sanitizeSvgStyleSheet(rawCss: string): string {
	if (!rawCss || rawCss.length > 200_000) return '';
	const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, ' ');
	if (css.includes('/*') || css.includes('*/')) return '';
	const output: string[] = [];
	let index = 0;
	while (index < css.length) {
		while (index < css.length && /\s/.test(css[index]!)) index += 1;
		if (index >= css.length) break;
		if (css[index] === '@') {
			index = skipAtRule(css, index);
			continue;
		}
		const open = css.indexOf('{', index);
		if (open < 0) break;
		const semi = css.indexOf(';', index);
		if (semi >= 0 && semi < open) {
			index = semi + 1;
			continue;
		}
		const selector = css.slice(index, open).trim();
		const close = css.indexOf('}', open + 1);
		if (close < 0) break;
		const body = css.slice(open + 1, close);
		index = close + 1;
		if (!isSafeCssSelector(selector)) continue;
		const declarations = sanitizeInlineSvgStyle(body);
		if (!declarations) continue;
		output.push(`${selector} { ${declarations}; }`);
	}
	return output.join('\n');
}
