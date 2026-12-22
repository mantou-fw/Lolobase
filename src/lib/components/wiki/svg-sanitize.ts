const SAFE_SVG_TAGS = new Set([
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
	'stop'
]);

const SAFE_SVG_ATTRIBUTES = new Set([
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
	'stroke-opacity',
	'opacity',
	'font-size',
	'font-family',
	'font-weight',
	'font-style',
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
	/^(?:none|transparent|currentcolor|#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/+-]+\)|[a-z]{3,24})$/i;
const PAINT_ATTRIBUTES = new Set(['fill', 'stroke', 'stop-color', 'color']);
const URL_REF_ATTRIBUTES = new Set(['marker-start', 'marker-mid', 'marker-end', 'clip-path']);

function isUnsafeAttributeValue(name: string, rawValue: string): boolean {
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

/**
 * Strict SVG DOM allowlist hardening used before importing Mermaid/Excalidraw
 * markup into the live document. Removes dangerous elements/attributes and
 * blocks script URLs including XML-entity-decoded/whitespace obfuscated forms.
 */
export function hardenSvgElement(root: Element): void {
	const elements = [root, ...root.querySelectorAll('*')];
	for (const element of elements) {
		const tag = element.nodeName.toLowerCase();
		if (!SAFE_SVG_TAGS.has(tag)) {
			element.remove();
			continue;
		}
		for (const attribute of [...element.attributes]) {
			const name = attribute.name.toLowerCase();
			if (
				!SAFE_SVG_ATTRIBUTES.has(name) ||
				name.startsWith('on') ||
				name === 'href' ||
				name === 'xlink:href' ||
				name === 'src' ||
				name === 'style'
			) {
				element.removeAttribute(attribute.name);
				continue;
			}
			if (isUnsafeAttributeValue(name, attribute.value)) {
				element.removeAttribute(attribute.name);
			}
		}
	}
}
