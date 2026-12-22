import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';
import { parseExcalidrawScene } from '../../domain/drawing/drawing.schema.js';
import { renderExcalidrawSceneToSvg } from '../../domain/drawing/excalidraw-svg.js';
import type { ExcalidrawScene } from '../../domain/drawing/drawing.types.js';
import { MERMAID_INIT_OPTIONS } from '../../domain/diagram/mermaid-config.js';
import { hardenSvgElement } from './svg-sanitize.js';

describe('C-1 SVG/DOM hardening and Mermaid config', () => {
	it('strictly validates and clamps Excalidraw scene fields with an explicit whitelist', () => {
		const sceneJson = JSON.stringify({
			elements: [
				{
					id: 'rect-1',
					type: 'rectangle',
					x: 1e9,
					y: -1e9,
					width: 99999999,
					height: -99999999,
					strokeColor: 'red" onload="alert(1)',
					backgroundColor: 'url(javascript:alert(1))',
					strokeWidth: 1e999,
					opacity: 250,
					roughness: 999,
					href: 'javascript:alert(1)',
					onclick: 'alert(1)',
					style: 'background:url(javascript:alert(1))',
					__proto__: { polluted: true }
				},
				{
					id: 'text-1',
					type: 'text',
					x: 10,
					y: 20,
					width: 200,
					height: 40,
					strokeColor: '#0f172a',
					backgroundColor: 'transparent',
					strokeWidth: 2,
					opacity: 100,
					text: '<script>alert(1)</script>',
					fontSize: 24
				},
				{
					id: 'bad-x',
					type: 'rectangle',
					x: '0; alert(1)',
					y: 0,
					width: 10,
					height: 10
				},
				{
					id: 'bad-font',
					type: 'text',
					x: 0,
					y: 0,
					width: 10,
					height: 10,
					fontSize: 1e999,
					text: 'bad'
				},
				{
					id: 'bad-points',
					type: 'arrow',
					x: 0,
					y: 0,
					width: 10,
					height: 10,
					points: [
						[0, 0],
						['1', 2]
					]
				},
				{
					id: 'deleted',
					type: 'rectangle',
					x: 0,
					y: 0,
					width: 10,
					height: 10,
					isDeleted: true
				},
				{
					id: 'arrow-1',
					type: 'arrow',
					x: 0,
					y: 0,
					width: 10,
					height: 10,
					points: [
						[0, 0],
						[1e9, -1e9]
					]
				}
			],
			appState: {
				viewBackgroundColor: '"><script>alert(1)</script>',
				gridSize: 1e9,
				extra: 'not copied'
			},
			source: 'custom'
		}).replace('"fontSize":null', '"fontSize":1e999');

		const scene = parseExcalidrawScene(sceneJson);
		expect(scene.elements.map((element) => element.id)).toEqual(['rect-1', 'text-1', 'arrow-1']);
		const [rect, text, arrow] = scene.elements;
		expect(rect.x).toBe(100000);
		expect(rect.y).toBe(-100000);
		expect(rect.width).toBe(100000);
		expect(rect.height).toBe(-100000);
		expect(rect.strokeColor).toBe('#1e293b');
		expect(rect.backgroundColor).toBe('transparent');
		expect(rect.strokeWidth).toBe(2);
		expect(rect.opacity).toBe(100);
		expect(rect.roughness).toBe(10);
		expect(Object.keys(rect)).not.toContain('href');
		expect(Object.keys(rect)).not.toContain('onclick');
		expect(Object.keys(rect)).not.toContain('style');
		expect(Object.prototype.hasOwnProperty.call(rect, 'polluted')).toBe(false);
		expect(text.text).toBe('<script>alert(1)</script>');
		expect(text.fontSize).toBe(24);
		expect(arrow.points).toEqual([
			[0, 0],
			[100000, -100000]
		]);
		expect(scene.appState.viewBackgroundColor).toBe('transparent');
		expect(scene.appState.gridSize).toBe(500);
		expect(scene.appState).not.toHaveProperty('extra');
		expect(scene.source).toBe('custom');
	});

	it('escapes all SVG interpolation and blocks injected markup/attributes in rendered Excalidraw SVG', async () => {
		const maliciousScene = {
			type: 'excalidraw',
			version: 2,
			source: 'malicious',
			elements: [
				{
					id: 'text-1',
					type: 'text',
					x: 10,
					y: 10,
					width: 200,
					height: 40,
					strokeColor: 'red" onload="alert(1)',
					backgroundColor: 'url(javascript:alert(1))',
					strokeWidth: Number.POSITIVE_INFINITY,
					opacity: 100,
					fontSize: 18,
					text: '</text><script>alert("x")</script>\n" onmouseover="alert(2)'
				},
				{
					id: 'rect-1',
					type: 'rectangle',
					x: 0,
					y: 0,
					width: 100,
					height: 40,
					strokeColor: '" onclick="alert(1)',
					backgroundColor: 'rgb(1,2,3);url(javascript:alert(1))',
					strokeWidth: 2,
					opacity: 50
				},
				{
					id: 'arrow-1',
					type: 'arrow',
					x: 0,
					y: 0,
					width: 10,
					height: 10,
					strokeColor: '#2563eb',
					backgroundColor: 'transparent',
					strokeWidth: 2,
					opacity: 100,
					points: [
						[0, 0],
						['bad', Number.NaN],
						[Number.POSITIVE_INFINITY, 5],
						[50, 50]
					]
				}
			],
			appState: {
				viewBackgroundColor: '"><script>alert(1)</script>',
				gridSize: 20
			}
		} as unknown as ExcalidrawScene;

		const svg = renderExcalidrawSceneToSvg(maliciousScene);
		expect(svg).not.toContain('<script');
		expect(svg).not.toContain('javascript:');
		expect(svg).not.toContain('NaN');
		expect(svg).not.toContain('Infinity');

		const window = new Window();
		try {
			const parsed = new window.DOMParser().parseFromString(svg, 'image/svg+xml');
			expect(parsed.querySelector('parsererror')).toBeNull();
			expect(parsed.documentElement?.nodeName.toLowerCase()).toBe('svg');
			expect(parsed.querySelector('script')).toBeNull();
			expect(parsed.querySelectorAll('[onload],[onclick],[onmouseover]')).toHaveLength(0);
			for (const element of parsed.querySelectorAll('*')) {
				for (const attribute of [...element.attributes]) {
					expect(attribute.name.toLowerCase().startsWith('on')).toBe(false);
					expect((attribute.value ?? '').toLowerCase()).not.toContain('javascript:');
				}
			}
			const text = parsed.querySelector('text');
			expect(text?.textContent).toContain('<script>alert("x")</script>');
			const path = parsed.querySelector('path[marker-end]');
			expect(path?.getAttribute('d')).toBe('M 0 0 L 50 50');
		} finally {
			await window.close();
		}
	});

	it('hardenSvgElement enforces the allowlist and strips SMIL/event/style/entity obfuscated URLs', async () => {
		const payload = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onload="alert(1)">
			<script>alert(1)</script>
			<a href="javascript:alert(1)"><text>bad link</text></a>
			<foreignObject><div xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="alert(1)" /></div></foreignObject>
			<style>@import url(https://evil.example/style.css);</style>
			<use href="https://evil.example/x.svg#a" />
			<image href="https://evil.example/a.png" />
			<iframe src="javascript:alert(1)" />
			<animate attributeName="href" values="javascript:alert(1)" />
			<set attributeName="onmouseover" to="alert(1)" />
			<rect id="ok" class="node" width="10" height="10" fill="url(#grad)" stroke="url(javascript:alert(1))" onclick="alert(1)" style="fill:url(https://evil.example)" data-x="1" />
			<rect id="safe-http" width="1" height="1" fill="https://evil.example/a.png" />
			<rect id="entity-newline" width="1" height="1" fill="java&#10;script:alert(1)" />
			<rect id="entity-char" width="1" height="1" fill="&#106;avascript:alert(1)" />
			<rect id="entity-control" width="1" height="1" fill="&#x01;javascript:alert(1)" />
			<rect id="data-uri" width="1" height="1" fill="data:image/svg+xml;base64,PHN2Zz4=" />
			<rect id="xlink-href" width="1" height="1" xlink:href="javascript:alert(1)" />
			<path d="M0 0 L10 10" fill="url(#safeMarker)" marker-end="url(#arrow)" transform="translate(1,2)" />
			<defs>
				<marker id="arrow"><path d="M0 0 L10 5" /></marker>
				<linearGradient id="grad"><stop offset="0" stop-color="#fff" /></linearGradient>
			</defs>
			<text x="1" y="2">hello</text>
		</svg>`;

		const window = new Window();
		try {
			const parsed = new window.DOMParser().parseFromString(payload, 'image/svg+xml');
			const root = parsed.documentElement;
			expect(root).toBeTruthy();
			hardenSvgElement(root as unknown as Element);

			expect(
				root.querySelector('script, style, use, image, iframe, animate, set, a, foreignObject')
			).toBeNull();
			expect(root.getAttribute('onload')).toBeNull();
			expect(root.querySelector('rect[onclick]')).toBeNull();
			expect(root.querySelector('[style]')).toBeNull();
			expect(root.querySelector('[data-x]')).toBeNull();
			expect(root.querySelector('[href]')).toBeNull();
			expect(root.querySelector('[xlink\\:href]')).toBeNull();

			const ok = root.querySelector('#ok');
			expect(ok).not.toBeNull();
			expect(ok?.getAttribute('width')).toBe('10');
			expect(ok?.getAttribute('fill')).toBe('url(#grad)');
			expect(ok?.getAttribute('stroke')).toBeNull();
			expect(ok?.getAttribute('class')).toBe('node');

			const keepPath = root.querySelector('path[marker-end]');
			expect(keepPath?.getAttribute('fill')).toBe('url(#safeMarker)');
			expect(keepPath?.getAttribute('marker-end')).toBe('url(#arrow)');
			expect(keepPath?.getAttribute('transform')).toBe('translate(1,2)');

			for (const id of ['safe-http', 'entity-newline', 'entity-char', 'entity-control', 'data-uri']) {
				const rect = root.querySelector(`#${id}`);
				expect(rect, id).not.toBeNull();
				expect(rect?.getAttribute('fill'), id).toBeNull();
			}
			expect(root.querySelector('text')?.textContent).toBe('hello');
			for (const element of root.querySelectorAll('*')) {
				for (const attribute of [...element.attributes]) {
					expect(attribute.name.toLowerCase().startsWith('on')).toBe(false);
					const compact = (attribute.value ?? '').replace(/\s+/g, '').toLowerCase();
					expect(compact).not.toContain('javascript:');
					expect(compact).not.toContain('vbscript:');
					expect(compact).not.toContain('data:');
				}
			}
		} finally {
			await window.close();
		}
	});

	it('configures Mermaid SVG text labels (no foreignObject/htmlLabels) and uses safe DOM imports', async () => {
		expect(MERMAID_INIT_OPTIONS).toMatchObject({
			startOnLoad: false,
			securityLevel: 'strict',
			htmlLabels: false
		});
		const source = await readFile(
			path.resolve('src/lib/components/wiki/MarkdownContent.svelte'),
			'utf8'
		);
		expect(source).toContain('...MERMAID_INIT_OPTIONS');
		expect(source).toContain('hardenSvgElement(root)');
		expect(source).toContain('textContent');
		expect(source).not.toContain('innerHTML');
		expect(source).not.toContain('htmlLabels: true');
	});
});
