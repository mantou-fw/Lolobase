import type { ExcalidrawElement, ExcalidrawScene } from './drawing.types.js';

function escapeXml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

function toNumber(value: unknown, fallback: number, min = -100_000, max = 100_000): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
	return Math.max(min, Math.min(max, value));
}

function fmt(value: unknown, fallback = 0, min = -100_000, max = 100_000): string {
	return String(toNumber(value, fallback, min, max));
}

function safeColor(value: unknown, fallback: string): string {
	if (typeof value !== 'string') return fallback;
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > 80 || /[\u0000-\u001f\u007f<>"'\\]/.test(trimmed)) return fallback;
	if (/^#[0-9a-fA-F]{3,8}$/.test(trimmed)) return trimmed;
	if (/^(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/+-]+\)$/i.test(trimmed)) return trimmed;
	if (/^[a-z]{3,20}$/i.test(trimmed)) return trimmed;
	return fallback;
}

function safePoints(points: unknown): Array<[number, number]> {
	if (!Array.isArray(points)) return [];
	const output: Array<[number, number]> = [];
	for (const point of points.slice(0, 10_000)) {
		if (!Array.isArray(point) || point.length < 2) continue;
		if (typeof point[0] !== 'number' || !Number.isFinite(point[0])) continue;
		if (typeof point[1] !== 'number' || !Number.isFinite(point[1])) continue;
		output.push([
			Math.max(-100_000, Math.min(100_000, point[0])),
			Math.max(-100_000, Math.min(100_000, point[1]))
		]);
	}
	return output;
}

function getElementBounds(el: ExcalidrawElement): {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
} {
	const x = toNumber(el.x, 0);
	const y = toNumber(el.y, 0);
	const points = safePoints(el.points);
	if (points.length > 0) {
		let minX = x;
		let minY = y;
		let maxX = x;
		let maxY = y;
		for (const [px, py] of points) {
			minX = Math.min(minX, x + px);
			minY = Math.min(minY, y + py);
			maxX = Math.max(maxX, x + px);
			maxY = Math.max(maxY, y + py);
		}
		return { minX, minY, maxX, maxY };
	}

	const width = toNumber(el.width, 120);
	const height = toNumber(el.height, 60);
	const x2 = x + width;
	const y2 = y + height;
	return {
		minX: Math.min(x, x2),
		minY: Math.min(y, y2),
		maxX: Math.max(x, x2),
		maxY: Math.max(y, y2)
	};
}

function renderElementSvg(el: ExcalidrawElement, index: number): string {
	const opacity = Math.max(0, Math.min(1, toNumber(el.opacity, 100, 0, 100) / 100));
	const stroke = escapeXml(safeColor(el.strokeColor, '#1e293b'));
	const rawFill = safeColor(el.backgroundColor, 'transparent');
	const fill = rawFill !== 'transparent' ? escapeXml(rawFill) : 'none';
	const sw = fmt(el.strokeWidth, 2, 0.1, 100);
	const x = toNumber(el.x, 0);
	const y = toNumber(el.y, 0);
	const width = toNumber(el.width, 120);
	const height = toNumber(el.height, 60);

	if (el.type === 'rectangle') {
		const rx = Math.min(x, x + width);
		const ry = Math.min(y, y + height);
		const rw = Math.abs(width);
		const rh = Math.abs(height);
		return `<rect x="${fmt(rx)}" y="${fmt(ry)}" width="${fmt(rw, 120, 0)}" height="${fmt(rh, 60, 0)}" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" opacity="${opacity}" />`;
	}

	if (el.type === 'ellipse') {
		const cx = x + width / 2;
		const cy = y + height / 2;
		const rx = Math.abs(width) / 2;
		const ry = Math.abs(height) / 2;
		return `<ellipse cx="${fmt(cx)}" cy="${fmt(cy)}" rx="${fmt(rx, 60, 0)}" ry="${fmt(ry, 30, 0)}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" opacity="${opacity}" />`;
	}

	if (el.type === 'diamond') {
		const cx = x + width / 2;
		const cy = y + height / 2;
		const pts = `${fmt(cx)},${fmt(y)} ${fmt(x + width)},${fmt(cy)} ${fmt(cx)},${fmt(y + height)} ${fmt(x)},${fmt(cy)}`;
		return `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round" opacity="${opacity}" />`;
	}

	if (el.type === 'line' || el.type === 'arrow') {
		const rawPoints = safePoints(el.points);
		const pts: Array<[number, number]> =
			rawPoints.length >= 2 ? rawPoints : [[0, 0], [width, height]];
		const d = pts
			.map(([px, py], idx) => `${idx === 0 ? 'M' : 'L'} ${fmt(x + px)} ${fmt(y + py)}`)
			.join(' ');
		const marker = el.type === 'arrow' ? ` marker-end="url(#ex-arrow-${index})"` : '';
		const markerDef =
			el.type === 'arrow'
				? `<defs><marker id="ex-arrow-${index}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="${stroke}" /></marker></defs>`
				: '';
		return `${markerDef}<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" opacity="${opacity}"${marker} />`;
	}

	if (el.type === 'freedraw') {
		const pts = safePoints(el.points);
		if (pts.length < 2) return '';
		const d = pts
			.map(([px, py], idx) => `${idx === 0 ? 'M' : 'L'} ${fmt(x + px)} ${fmt(y + py)}`)
			.join(' ');
		return `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" opacity="${opacity}" />`;
	}

	if (el.type === 'text') {
		const fontSize = toNumber(el.fontSize, 18, 4, 512);
		const lines = (typeof el.text === 'string' ? el.text : '').split('\n');
		const tspans = lines
			.map(
				(line, idx) =>
					`<tspan x="${fmt(x)}" dy="${idx === 0 ? '0' : fmt(fontSize * 1.25)}">${escapeXml(line)}</tspan>`
			)
			.join('');
		return `<text x="${fmt(x)}" y="${fmt(y + fontSize)}" fill="${stroke}" font-size="${fmt(fontSize, 18, 4, 512)}" font-family="Inter, ui-sans-serif, system-ui, sans-serif" opacity="${opacity}">${tspans}</text>`;
	}

	return '';
}

export function renderExcalidrawSceneToSvg(scene: ExcalidrawScene): string {
	const elements = Array.isArray(scene.elements) ? scene.elements.slice(0, 1000) : [];
	if (elements.length === 0) {
		return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 160" width="400" height="160"><text x="200" y="85" text-anchor="middle" fill="#64748b" font-size="14" font-family="sans-serif">Empty Excalidraw canvas</text></svg>`;
	}

	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;

	for (const el of elements) {
		const b = getElementBounds(el);
		minX = Math.min(minX, b.minX);
		minY = Math.min(minY, b.minY);
		maxX = Math.max(maxX, b.maxX);
		maxY = Math.max(maxY, b.maxY);
	}
	if (![minX, minY, maxX, maxY].every((value) => Number.isFinite(value))) {
		return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 160" width="400" height="160"></svg>`;
	}

	const pad = 28;
	const vx = Math.floor(minX - pad);
	const vy = Math.floor(minY - pad);
	const vw = Math.max(160, Math.ceil(maxX - minX + pad * 2));
	const vh = Math.max(100, Math.ceil(maxY - minY + pad * 2));

	const background = safeColor(scene.appState?.viewBackgroundColor, 'transparent');
	const bg =
		background && background !== 'transparent'
			? `<rect x="${fmt(vx)}" y="${fmt(vy)}" width="${fmt(vw, 160, 0)}" height="${fmt(vh, 100, 0)}" fill="${escapeXml(background)}" />`
			: '';

	const body = elements.map((el, idx) => renderElementSvg(el, idx)).join('');
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${fmt(vx)} ${fmt(vy)} ${fmt(vw, 160, 0)} ${fmt(vh, 100, 0)}" width="100%" height="100%">${bg}${body}</svg>`;
}
