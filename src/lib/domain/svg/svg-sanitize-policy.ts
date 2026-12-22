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
	'textpath',
	'defs',
	'marker',
	'title',
	'desc',
	'clippath',
	'lineargradient',
	'radialgradient',
	'stop',
	'pattern',
	'mask',
	'symbol',
	'filter',
	'fedropshadow',
	'fegaussianblur',
	'feoffset',
	'feblend',
	'fecolormatrix',
	'fecomponenttransfer',
	'fecomposite',
	'feconvolvematrix',
	'fediffuselighting',
	'fedisplacementmap',
	'fedistantlight',
	'feflood',
	'fefunca',
	'fefuncb',
	'fefuncg',
	'fefuncr',
	'femerge',
	'femergenode',
	'femorphology',
	'fepointlight',
	'fespecularlighting',
	'fespotlight',
	'fetile',
	'feturbulence',
	'style'
]);

/** Canonical camelCase SVG element names preserved by htmlparser2 v12 in server sanitization. */
export const SAFE_SVG_CAMEL_TAGS = [
	'linearGradient',
	'radialGradient',
	'clipPath',
	'textPath',
	'feDropShadow',
	'feGaussianBlur',
	'feOffset',
	'feBlend',
	'feColorMatrix',
	'feComponentTransfer',
	'feComposite',
	'feConvolveMatrix',
	'feDiffuseLighting',
	'feDisplacementMap',
	'feDistantLight',
	'feFlood',
	'feFuncA',
	'feFuncB',
	'feFuncG',
	'feFuncR',
	'feMerge',
	'feMergeNode',
	'feMorphology',
	'fePointLight',
	'feSpecularLighting',
	'feSpotLight',
	'feTile',
	'feTurbulence'
];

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
	'transform-origin',
	'marker-start',
	'marker-mid',
	'marker-end',
	'refx',
	'refy',
	'markerwidth',
	'markerheight',
	'markerunits',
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
	'clip-rule',
	'clippathunits',
	'filter',
	'flood-color',
	'flood-opacity',
	'stop-color',
	'stop-opacity',
	'offset',
	'lighting-color',
	'azimuth',
	'elevation',
	'gradientunits',
	'gradienttransform',
	'patternunits',
	'patterntransform',
	'spreadmethod',
	'filterunits',
	'primitiveunits',
	'maskunits',
	'maskcontentunits',
	'color-interpolation-filters',
	'in',
	'in2',
	'result',
	'stddeviation',
	'mode',
	'type',
	'values',
	'operator',
	'k1',
	'k2',
	'k3',
	'k4',
	'tablevalues',
	'slope',
	'intercept',
	'amplitude',
	'exponent',
	'radius',
	'scale',
	'seed',
	'stitchtiles',
	'basefrequency',
	'numoctaves',
	'xchannelselector',
	'ychannelselector',
	'surfacescale',
	'specularconstant',
	'specularexponent',
	'limitingconeangle',
	'pointsatx',
	'pointsaty',
	'pointsatz',
	'kernelmatrix',
	'order',
	'divisor',
	'bias',
	'targetx',
	'targety',
	'preservealpha',
	'diffuseconstant',
	'datatype',
	'textlength',
	'lengthadjust',
	'data-look',
	'data-color-id',
	'data-edge',
	'data-et',
	'data-from',
	'data-id',
	'data-points',
	'data-to',
	'data-type'
]);

/** Canonical camelCase SVG attribute names accepted by sanitize-html in addition to lowercase forms. */
export const SAFE_SVG_CAMEL_ATTRIBUTES = [
	'viewBox',
	'preserveAspectRatio',
	'clipPathUnits',
	'markerUnits',
	'markerWidth',
	'markerHeight',
	'refX',
	'refY',
	'gradientUnits',
	'gradientTransform',
	'patternUnits',
	'patternTransform',
	'spreadMethod',
	'filterUnits',
	'primitiveUnits',
	'maskUnits',
	'maskContentUnits',
	'floodColor',
	'floodOpacity',
	'colorInterpolationFilters',
	'stdDeviation',
	'kernelMatrix',
	'tableValues',
	'baseFrequency',
	'numOctaves',
	'stitchTiles',
	'xChannelSelector',
	'yChannelSelector',
	'surfaceScale',
	'specularConstant',
	'specularExponent',
	'limitingConeAngle',
	'pointsAtX',
	'pointsAtY',
	'pointsAtZ',
	'diffuseConstant',
	'targetX',
	'targetY',
	'preserveAlpha',
	'textLength',
	'lengthAdjust'
];

const SAFE_ID_RE = /^[A-Za-z0-9_:-]{1,128}$/;
const SAFE_DATA_VALUE_RE = /^[A-Za-z0-9 _.:/+=,@#%>-]{0,1024}$/;
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const SAFE_ID_URL_RE = /^url\(\s*#[A-Za-z0-9_:-]+\s*\)$/i;
const SAFE_PAINT_RE =
	/^(?:none|transparent|currentcolor|context-fill|context-stroke|inherit|initial|unset|#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/+-]+\)|[a-z]{3,24})$/i;
const PAINT_ATTRIBUTES = new Set(['fill', 'stroke', 'stop-color', 'color', 'flood-color', 'lighting-color']);
const URL_REF_ATTRIBUTES = new Set([
	'marker-start',
	'marker-mid',
	'marker-end',
	'clip-path',
	'filter',
	'mask'
]);

export function isSafeSvgId(value: string): boolean {
	return SAFE_ID_RE.test(value);
}

export function isSafeSvgDataAttribute(name: string, rawValue: string): boolean {
	const value = rawValue.trim();
	if (!value) return true;
	if (CONTROL_RE.test(value)) return false;
	const compact = value.replace(/\s+/g, '').toLowerCase();
	if (
		compact.includes('javascript:') ||
		compact.includes('vbscript:') ||
		compact.includes('data:') ||
		compact.includes('expression(')
	) {
		return false;
	}
	if (value.includes('url(') || value.includes('URL(')) return false;
	return SAFE_DATA_VALUE_RE.test(value);
}

export function isUnsafeSvgAttributeValue(name: string, rawValue: string): boolean {
	const value = rawValue.trim();
	if (!value) return false;
	if (CONTROL_RE.test(value)) return true;
	if (name.startsWith('data-')) return !isSafeSvgDataAttribute(name, value);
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
	'paint-order',
	'max-width',
	'max-height',
	'transform',
	'transform-origin',
	'rx',
	'ry'
]);

function splitImportant(rawValue: string): { value: string; important: boolean } | null {
	let value = rawValue.trim();
	let important = false;
	const match = value.match(/^(.*?)(?:\s*!\s*important)\s*$/i);
	if (match) {
		value = (match[1] ?? '').trim();
		important = true;
	}
	if (!value || value.includes('!')) return null;
	return { value, important };
}

function rejectUnsafeCssValue(rawValue: string): string | null {
	const parsed = splitImportant(rawValue);
	if (!parsed) return null;
	const value = parsed.value;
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

const SAFE_TRANSFORM_FUNCTIONS = new Set([
	'translate',
	'translatex',
	'translatey',
	'translatez',
	'translate3d',
	'scale',
	'scalex',
	'scaley',
	'scalez',
	'scale3d',
	'rotate',
	'rotatex',
	'rotatey',
	'rotatez',
	'rotate3d',
	'skew',
	'skewx',
	'skewy',
	'matrix',
	'matrix3d'
]);
const SAFE_TRANSFORM_ARG_RE =
	/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:px|em|rem|%|deg|rad|grad|turn)?$/i;

function isSafeCssTransform(value: string): boolean {
	let rest = value.trim();
	let count = 0;
	while (rest) {
		const match = /^([a-z][a-z0-9]*)\(\s*([^()]*)\s*\)\s*/i.exec(rest);
		if (!match) return false;
		const fn = match[1]!.toLowerCase();
		if (!SAFE_TRANSFORM_FUNCTIONS.has(fn)) return false;
		const args = (match[2] ?? '').split(/[\s,]+/).filter(Boolean);
		if (args.length === 0 || args.length > 16) return false;
		if (!args.every((arg) => SAFE_TRANSFORM_ARG_RE.test(arg))) return false;
		rest = rest.slice(match[0].length);
		count += 1;
		if (count > 16) return false;
	}
	return count > 0;
}

function isSafeTransformOrigin(value: string): boolean {
	const parts = value.split(/[\s,]+/).filter(Boolean);
	if (parts.length === 0 || parts.length > 3) return false;
	return parts.every(
		(part) => /^(?:center|top|bottom|left|right)$/i.test(part) || isSafeCssLength(part)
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
	if (property === 'max-width' || property === 'max-height') {
		return /^none$/i.test(value) || isSafeCssLength(value);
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
	if (property === 'transform') return isSafeCssTransform(value);
	if (property === 'transform-origin') return isSafeTransformOrigin(value);
	if (property === 'rx' || property === 'ry') {
		return /^auto$/i.test(value) || isSafeCssLength(value);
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
		const rawValue = declaration.slice(colon + 1).trim();
		if (!CSS_PROPERTY_RE.test(property) || !SAFE_CSS_PROPERTIES.has(property)) continue;
		const parsed = splitImportant(rawValue);
		if (!parsed || !isSafeCssValue(property, parsed.value)) continue;
		safe.push(
			`${property}: ${parsed.value.replace(/\s+/g, ' ')}${parsed.important ? ' !important' : ''}`
		);
	}
	return safe.join('; ');
}

export interface SvgStyleScopeOptions {
	scopeId: string;
	originalScopeId?: string;
}

interface ParsedCompound {
	raw: string;
	typeName: string;
	ids: string[];
	classes: string[];
	attrNames: string[];
	pseudoNames: string[];
	hasPseudoFirst: boolean;
}

const DENIED_PSEUDOS = new Set([
	'root',
	'host',
	'host-context',
	'has',
	'slotted',
	'part',
	'global',
	'deep'
]);

function isIdentStart(char: string): boolean {
	return /[A-Za-z_]/.test(char);
}

function isIdentChar(char: string): boolean {
	return /[A-Za-z0-9_-]/.test(char);
}

function readIdentifier(input: string, start: number, allowColon = false): { value: string; end: number } | null {
	let index = start;
	if (index >= input.length) return null;
	const first = input[index]!;
	if (allowColon) {
		if (!/[A-Za-z0-9_:-]/.test(first)) return null;
	} else if (!isIdentStart(first)) {
		return null;
	}
	index += 1;
	while (index < input.length) {
		const char = input[index]!;
		if (allowColon ? /[A-Za-z0-9_:-]/.test(char) : isIdentChar(char)) index += 1;
		else break;
	}
	return { value: input.slice(start, index), end: index };
}

function readAttributeSelector(
	input: string,
	start: number
): { end: number; attrName: string } | null {
	let index = start + 1;
	const skipSpaces = () => {
		while (index < input.length && /\s/.test(input[index]!)) index += 1;
	};
	skipSpaces();
	const nameStart = index;
	const attrName = readIdentifier(input, index, true);
	if (!attrName) return null;
	const lowerName = attrName.value.toLowerCase();
	if (lowerName.startsWith('on')) return null;
	index = attrName.end;
	skipSpaces();
	if (index >= input.length) return null;
	if (input[index] === ']') return { end: index + 1, attrName: attrName.value };
	const operator = /^(?:~=|\|=|\^=|\$=|\*=|=)/.exec(input.slice(index));
	if (!operator) return null;
	index += operator[0].length;
	skipSpaces();
	if (index >= input.length) return null;
	let value = '';
	const first = input[index]!;
	if (first === '"' || first === "'") {
		const quote = first;
		index += 1;
		const valueStart = index;
		while (index < input.length && input[index] !== quote) {
			const char = input[index]!;
			if (!/[A-Za-z0-9 _.:#%+-]/.test(char)) return null;
			index += 1;
		}
		if (index >= input.length) return null;
		value = input.slice(valueStart, index);
		index += 1;
	} else {
		const valueStart = index;
		while (index < input.length && /[A-Za-z0-9_.:#%+-]/.test(input[index]!)) index += 1;
		value = input.slice(valueStart, index);
	}
	if (!value || value.length > 120) return null;
	skipSpaces();
	if (input[index] !== ']') return null;
	void nameStart;
	return { end: index + 1, attrName: attrName.value };
}

function readPseudoSelector(
	input: string,
	start: number
): { end: number; pseudoName: string } | null {
	let index = start + 1;
	if (input[index] === ':') return null;
	const name = readIdentifier(input, index, false);
	if (!name) return null;
	const pseudoName = name.value.toLowerCase();
	if (DENIED_PSEUDOS.has(pseudoName)) return null;
	index = name.end;
	if (input[index] === '(') {
		const open = index;
		const close = input.indexOf(')', open + 1);
		if (close < 0) return null;
		const inner = input.slice(open + 1, close).trim();
		if (!inner || input.slice(open + 1, close).includes('(')) return null;
		if (pseudoName === 'not') {
			const innerCompound = readCompoundSelector(inner, 0);
			if (!innerCompound || innerCompound.end !== inner.length) return null;
			if (innerCompound.parsed.pseudoNames.some((ne) => DENIED_PSEUDOS.has(ne))) return null;
		} else if (
			/^(?:nth-child|nth-last-child|nth-of-type|nth-last-of-type)$/.test(pseudoName)
		) {
			if (!/^(?:odd|even|\d+|[0-9]*n(?:\s*[+-]\s*\d+)?)$/i.test(inner)) return null;
		} else {
			return null;
		}
		index = close + 1;
	}
	return { end: index, pseudoName };
}

function readCompoundSelector(
	input: string,
	start: number
): { end: number; parsed: ParsedCompound } | null {
	let index = start;
	const rawStart = start;
	let typeName = '';
	const ids: string[] = [];
	const classes: string[] = [];
	const attrNames: string[] = [];
	const pseudoNames: string[] = [];
	const hasPseudoFirst = input[index] === ':';
	if (input[index] === '*') {
		typeName = '*';
		index += 1;
	} else if (input[index] && isIdentStart(input[index]!)) {
		const type = readIdentifier(input, index, false);
		if (!type) return null;
		typeName = type.value;
		index = type.end;
	}
	let components = Boolean(typeName);
	for (;;) {
		const char = input[index];
		if (char === '#') {
			const id = readIdentifier(input, index + 1, true);
			if (!id || !SAFE_ID_RE.test(id.value)) return null;
			ids.push(id.value);
			index = id.end;
			components = true;
		} else if (char === '.') {
			const cls = readIdentifier(input, index + 1, false);
			if (!cls) return null;
			classes.push(cls.value);
			index = cls.end;
			components = true;
		} else if (char === '[') {
			const attr = readAttributeSelector(input, index);
			if (!attr) return null;
			attrNames.push(attr.attrName);
			index = attr.end;
			components = true;
		} else if (char === ':') {
			const pseudo = readPseudoSelector(input, index);
			if (!pseudo) return null;
			pseudoNames.push(pseudo.pseudoName);
			index = pseudo.end;
			components = true;
		} else {
			break;
		}
	}
	if (!components) return null;
	return {
		end: index,
		parsed: {
			raw: input.slice(rawStart, index),
			typeName,
			ids,
			classes,
			attrNames,
			pseudoNames,
			hasPseudoFirst
		}
	};
}

function parseComplexSelector(input: string): { first: ParsedCompound } | null {
	let index = 0;
	const skipWhitespace = (): boolean => {
		let hadWhitespace = false;
		while (index < input.length && /\s/.test(input[index]!)) {
			index += 1;
			hadWhitespace = true;
		}
		return hadWhitespace;
	};
	skipWhitespace();
	let first: ParsedCompound | null = null;
	let compoundCount = 0;
	let expectCompound = true;
	while (index < input.length) {
		if (!expectCompound) {
			const hadWhitespace = skipWhitespace();
			if (index >= input.length) break;
			const next = input[index]!;
			if (next === '>') {
				index += 1;
				skipWhitespace();
				expectCompound = true;
				continue;
			}
			if (next === '+' || next === '~') return null;
			if (!hadWhitespace) return null;
			expectCompound = true;
		}
		const compound = readCompoundSelector(input, index);
		if (!compound) return null;
		if (!first) first = compound.parsed;
		compoundCount += 1;
		index = compound.end;
		expectCompound = false;
	}
	if (!first || compoundCount === 0 || expectCompound) return null;
	return { first };
}

function splitSelectorList(selectorList: string): string[] {
	const parts: string[] = [];
	let current = '';
	let square = 0;
	let paren = 0;
	let quote: string | null = null;
	for (const char of selectorList) {
		if (quote) {
			current += char;
			if (char === quote) quote = null;
			continue;
		}
		if (char === '"' || char === "'") {
			quote = char;
			current += char;
		} else if (char === '[') {
			square += 1;
			current += char;
		} else if (char === ']') {
			square -= 1;
			if (square < 0) return [];
			current += char;
		} else if (char === '(') {
			paren += 1;
			current += char;
		} else if (char === ')') {
			paren -= 1;
			if (paren < 0) return [];
			current += char;
		} else if (char === ',' && square === 0 && paren === 0) {
			parts.push(current);
			current = '';
		} else {
			current += char;
		}
	}
	if (quote || square !== 0 || paren !== 0) return [];
	parts.push(current);
	return parts;
}

function scopeSingleSelector(rawSelector: string, options: SvgStyleScopeOptions): string | null {
	let selector = rawSelector.trim();
	if (!selector || selector.length > 1000) return null;
	if (selector.includes('<') || selector.includes('}') || selector.includes('{')) return null;
	selector = selector.replace(/&gt;/gi, '>');
	const scopeSelector = `#${options.scopeId}`;
	const originalScopeId = options.originalScopeId;
	if (originalScopeId && originalScopeId !== options.scopeId && isSafeSvgId(originalScopeId)) {
		const originalSelector = `#${originalScopeId}`;
		if (
			selector.startsWith(originalSelector) &&
			!/[A-Za-z0-9_:-]/.test(selector[originalSelector.length] ?? '')
		) {
			selector = `${scopeSelector}${selector.slice(originalSelector.length)}`;
		}
	}
	const parsed = parseComplexSelector(selector);
	if (!parsed) return null;
	const first = parsed.first;
	if (first.pseudoNames.some((name) => DENIED_PSEUDOS.has(name))) return null;
	const firstType = first.typeName.toLowerCase();
	if (firstType === 'html' || firstType === 'body' || firstType === 'head') return null;
	if (first.typeName === '*') return null;
	if (first.ids.length > 0) {
		if (first.ids.length === 1 && first.ids[0] === options.scopeId) return selector;
		return null;
	}
	if (first.hasPseudoFirst) return null;
	if (firstType === 'svg' && first.raw.toLowerCase().startsWith('svg')) {
		const scoped = `${scopeSelector}${first.raw.slice(3)}`;
		const rest = selector.slice(first.raw.length);
		return `${scoped}${rest}`;
	}
	if (first.raw.startsWith('[')) return null;
	return `${scopeSelector} ${selector}`;
}

function sanitizeSelectorList(selectorList: string, options: SvgStyleScopeOptions): string | null {
	if (!selectorList || selectorList.length > 2000) return null;
	const parts = splitSelectorList(selectorList);
	if (parts.length === 0 || parts.length > 50) return null;
	const scoped: string[] = [];
	for (const part of parts) {
		const next = scopeSingleSelector(part, options);
		if (!next) continue;
		scoped.push(next);
	}
	return scoped.length > 0 ? scoped.join(', ') : null;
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

/** Strictly allowlist and scope SVG stylesheet rules and presentation declarations. */
export function sanitizeSvgStyleSheet(rawCss: string, options: SvgStyleScopeOptions): string {
	if (!rawCss || rawCss.length > 200_000) return '';
	if (!options || !isSafeSvgId(options.scopeId)) return '';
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
		const selectorList = css.slice(index, open).trim();
		const close = css.indexOf('}', open + 1);
		if (close < 0) break;
		const body = css.slice(open + 1, close);
		index = close + 1;
		const scopedSelectors = sanitizeSelectorList(selectorList, options);
		if (!scopedSelectors) continue;
		const declarations = sanitizeInlineSvgStyle(body);
		if (!declarations) continue;
		output.push(`${scopedSelectors} { ${declarations}; }`);
	}
	return output.join('\n');
}
