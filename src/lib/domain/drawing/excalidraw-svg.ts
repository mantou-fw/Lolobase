import type { ExcalidrawElement, ExcalidrawScene } from './drawing.types.js';

function escapeXml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

function getElementBounds(el: ExcalidrawElement): {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
} {
	if (el.points && el.points.length > 0) {
		let minX = el.x;
		let minY = el.y;
		let maxX = el.x;
		let maxY = el.y;
		for (const [px, py] of el.points) {
			minX = Math.min(minX, el.x + px);
			minY = Math.min(minY, el.y + py);
			maxX = Math.max(maxX, el.x + px);
			maxY = Math.max(maxY, el.y + py);
		}
		return { minX, minY, maxX, maxY };
	}

	const x1 = el.x;
	const y1 = el.y;
	const x2 = el.x + el.width;
	const y2 = el.y + el.height;
	return {
		minX: Math.min(x1, x2),
		minY: Math.min(y1, y2),
		maxX: Math.max(x1, x2),
		maxY: Math.max(y1, y2)
	};
}

function renderElementSvg(el: ExcalidrawElement, index: number): string {
	const opacity = Math.max(0, Math.min(1, (el.opacity ?? 100) / 100));
	const stroke = escapeXml(el.strokeColor || '#1e293b');
	const fill =
		el.backgroundColor && el.backgroundColor !== 'transparent'
			? escapeXml(el.backgroundColor)
			: 'none';
	const sw = el.strokeWidth || 2;

	if (el.type === 'rectangle') {
		const rx = Math.min(el.x, el.x + el.width);
		const ry = Math.min(el.y, el.y + el.height);
		const rw = Math.abs(el.width);
		const rh = Math.abs(el.height);
		return `<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" opacity="${opacity}" />`;
	}

	if (el.type === 'ellipse') {
		const cx = el.x + el.width / 2;
		const cy = el.y + el.height / 2;
		const rx = Math.abs(el.width) / 2;
		const ry = Math.abs(el.height) / 2;
		return `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" opacity="${opacity}" />`;
	}

	if (el.type === 'diamond') {
		const cx = el.x + el.width / 2;
		const cy = el.y + el.height / 2;
		const pts = `${cx},${el.y} ${el.x + el.width},${cy} ${cx},${el.y + el.height} ${el.x},${cy}`;
		return `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round" opacity="${opacity}" />`;
	}

	if (el.type === 'line' || el.type === 'arrow') {
		const pts = el.points && el.points.length >= 2 ? el.points : [[0, 0], [el.width, el.height]];
		const d = pts
			.map(([px, py], idx) => `${idx === 0 ? 'M' : 'L'} ${el.x + px} ${el.y + py}`)
			.join(' ');
		const marker = el.type === 'arrow' ? ` marker-end="url(#ex-arrow-${index})"` : '';
		const markerDef =
			el.type === 'arrow'
				? `<defs><marker id="ex-arrow-${index}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="${stroke}" /></marker></defs>`
				: '';
		return `${markerDef}<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" opacity="${opacity}"${marker} />`;
	}

	if (el.type === 'freedraw') {
		const pts = el.points ?? [];
		if (pts.length < 2) return '';
		const d = pts
			.map(([px, py], idx) => `${idx === 0 ? 'M' : 'L'} ${el.x + px} ${el.y + py}`)
			.join(' ');
		return `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" opacity="${opacity}" />`;
	}

	if (el.type === 'text') {
		const fontSize = el.fontSize || 18;
		const lines = (el.text || '').split('\n');
		const tspans = lines
			.map(
				(line, idx) =>
					`<tspan x="${el.x}" dy="${idx === 0 ? 0 : fontSize * 1.25}">${escapeXml(line)}</tspan>`
			)
			.join('');
		return `<text x="${el.x}" y="${el.y + fontSize}" fill="${stroke}" font-size="${fontSize}" font-family="Inter, ui-sans-serif, system-ui, sans-serif" opacity="${opacity}">${tspans}</text>`;
	}

	return '';
}

export function renderExcalidrawSceneToSvg(scene: ExcalidrawScene): string {
	if (scene.elements.length === 0) {
		return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 160" width="400" height="160"><text x="200" y="85" text-anchor="middle" fill="#64748b" font-size="14" font-family="sans-serif">Empty Excalidraw canvas</text></svg>`;
	}

	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;

	for (const el of scene.elements) {
		const b = getElementBounds(el);
		minX = Math.min(minX, b.minX);
		minY = Math.min(minY, b.minY);
		maxX = Math.max(maxX, b.maxX);
		maxY = Math.max(maxY, b.maxY);
	}

	const pad = 28;
	const vx = Math.floor(minX - pad);
	const vy = Math.floor(minY - pad);
	const vw = Math.max(160, Math.ceil(maxX - minX + pad * 2));
	const vh = Math.max(100, Math.ceil(maxY - minY + pad * 2));

	const bg =
		scene.appState.viewBackgroundColor && scene.appState.viewBackgroundColor !== 'transparent'
			? `<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="${escapeXml(scene.appState.viewBackgroundColor)}" />`
			: '';

	const body = scene.elements.map((el, idx) => renderElementSvg(el, idx)).join('');
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="100%" height="100%">${bg}${body}</svg>`;
}
