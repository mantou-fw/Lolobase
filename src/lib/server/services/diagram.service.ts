import katex from 'katex';
import { deflateSync } from 'node:zlib';
import { getServerConfig } from '../config/env.js';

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

function sanitizeSvgMarkup(rawSvg: string): string {
	return rawSvg
		.replace(/<script[\s\S]*?<\/script>/gi, '')
		.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
		.replace(/javascript:/gi, '');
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

	const svg = await response.text();
	return sanitizeSvgMarkup(svg);
}
