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
			expect(root.textContent).toContain('bad link');
			expect(root.textContent).toContain('hello');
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

	it('preserves safe Mermaid style rules/inline styles and unwraps clickable labels', async () => {
		const payload = `<svg xmlns="http://www.w3.org/2000/svg" id="diagram">
			<style>
				#diagram .node rect, #diagram .node polygon { fill: #ECECFF; stroke: #9370DB; stroke-width: 1px; }
				#diagram .label text { fill: #333333; color: #333333; font-family: "Trebuchet MS", Arial, sans-serif; }
				#diagram .node > text { fill: #112233; }
				#diagram rect[data-look="neo"] { stroke: #445566 !important; }
				#diagram [id$="-arrowhead"] path { fill: #778899; }
				#diagram .doneText0 { fill: black!important; }
				#diagram .safeImportant { fill: #abcdef ! IMPORTANT ; }
				#diagram .badImportant { fill: red !evil; }
				#diagram path:nth-of-type(2) { fill: #123456; }
				#diagram rect:not(.skip) { stroke: #654321; }
				#diagram svg:not(.x) { opacity: 0.9; }
				#diagram .milestone { transform: rotate(45deg) scale(0.8,0.8); }
				#diagram .statediagram-state rect.basic { rx: 5px; ry: 5px; }
				#diagram .badTransform { transform: rotate(45deg) url(http://evil.example); }
				body { display: none; }
				html { opacity: 0.25; }
				* { fill: red; }
				:root { --host-color: red; }
				#host-id { display: none; }
				@import url(https://evil.example/style.css);
				#bad { fill: url(https://evil.example/x.svg); background: url(http://evil.example); }
				#expr { fill: expression(alert(1)); behavior: url(x.htc); -moz-binding: url(y.xml); }
				#js { fill: javascript:alert(1); stroke: data:image/svg+xml,AAAA; }
				&lt;/style&gt;&lt;script&gt;alert(99)&lt;/script&gt;
			</style>
			<svg style="max-width: 320px; display: block" data-look="neo" />
			<a href="javascript:alert(1)" onclick="alert(2)"><text class="label" style="fill: #333333; stroke: #9370DB; stroke-width: 1px; background: url(http://evil.example); fill: expression(alert(1));">Click label</text></a>
			<rect id="safe" data-look="neo" data-edge="a->b" lighting-color="#abcdef" azimuth="45" elevation="30" width="10" height="10" style="fill: #ECECFF; stroke: #9370DB; opacity: 0.9; position: absolute; filter: url(https://evil.example)" />
			<rect id="unsafe-style" width="1" height="1" style="fill: url(http://evil.example); stroke: javascript:alert(1)" />
		</svg>`;

		const window = new Window();
		try {
			const parsed = new window.DOMParser().parseFromString(payload, 'image/svg+xml');
			const root = parsed.documentElement;
			hardenSvgElement(root as unknown as Element);
			const rootId = root.getAttribute('id') ?? '';
			expect(rootId).not.toBe('');
			expect(rootId).not.toBe('diagram');

			expect(root.querySelector('a')).toBeNull();
			const text = root.querySelector('text.label');
			expect(text).not.toBeNull();
			expect(text?.textContent).toBe('Click label');
			expect(text?.getAttribute('style')).toBe('fill: #333333; stroke: #9370DB; stroke-width: 1px');

			const safeRect = root.querySelector('#safe');
			expect(safeRect?.getAttribute('style')).toContain('fill: #ECECFF');
			expect(safeRect?.getAttribute('style')).toContain('stroke: #9370DB');
			expect(safeRect?.getAttribute('style')).toContain('opacity: 0.9');
			expect(safeRect?.getAttribute('style')).not.toContain('position');
			expect(safeRect?.getAttribute('style')).not.toContain('filter');
			expect(safeRect?.getAttribute('data-look')).toBe('neo');
			expect(safeRect?.getAttribute('data-edge')).toBe('a->b');
			expect(safeRect?.getAttribute('lighting-color')).toBe('#abcdef');
			expect(safeRect?.getAttribute('azimuth')).toBe('45');
			expect(safeRect?.getAttribute('elevation')).toBe('30');
			expect(root.querySelector('#unsafe-style')?.getAttribute('style')).toBeNull();
			const nestedSvg = root.querySelector('svg');
			expect(nestedSvg?.getAttribute('style')).toBe('max-width: 320px; display: block');

			const styleText = root.querySelector('style')?.textContent ?? '';
			expect(styleText).toContain('fill: #ECECFF');
			expect(styleText).toContain('stroke: #9370DB');
			expect(styleText).toContain('fill: #333333');
			expect(styleText).toContain('font-family: "Trebuchet MS", Arial, sans-serif');
			expect(styleText).toContain('fill: black !important');
			expect(styleText).toContain('fill: #abcdef !important');
			expect(styleText).not.toContain('!evil');
			expect(styleText).toContain(`#${rootId} .node > text`);
			expect(styleText).toContain(`#${rootId} rect[data-look="neo"]`);
			expect(styleText).toContain(`#${rootId} [id$="-arrowhead"] path`);
			expect(styleText).toContain(`#${rootId} path:nth-of-type(2)`);
			expect(styleText).toContain(`#${rootId} rect:not(.skip)`);
			expect(styleText).toContain(`#${rootId} svg:not(.x)`);
			expect(styleText).toContain('transform: rotate(45deg) scale(0.8,0.8)');
			expect(styleText).toContain('rx: 5px');
			expect(styleText).toContain('ry: 5px');
			expect(styleText).not.toContain('badTransform');
			expect(styleText).not.toContain('#diagram');
			expect(styleText).not.toContain('#host-id');
			expect(styleText).not.toContain('body {');
			expect(styleText).not.toContain('html {');
			expect(styleText).not.toContain('* {');
			expect(styleText).not.toContain(':root');
			for (const forbidden of [
				'@import',
				'@keyframes',
				'url(http',
				'url(https',
				'url(#bad',
				'expression',
				'javascript:',
				'data:',
				'behavior',
				'-moz-binding',
				'</style',
				'<script'
			]) {
				expect(styleText.toLowerCase()).not.toContain(forbidden.toLowerCase());
			}
			expect(root.querySelector('script')).toBeNull();
		} finally {
			await window.close();
		}
	});

	it('preserves Mermaid real render colors, styles and labels after hardening', async () => {
		const window = new Window({ url: 'http://localhost/' });
		const keys = [
			'window',
			'document',
			'DOMParser',
			'XMLSerializer',
			'Element',
			'HTMLElement',
			'SVGElement',
			'Node',
			'CSSStyleSheet',
			'getComputedStyle',
			'MutationObserver',
			'ShadowRoot',
			'DocumentFragment',
			'Text',
			'Comment',
			'Event',
			'CustomEvent',
			'NodeFilter',
			'SVGSVGElement'
		] as const;
		const previous = new Map<string, PropertyDescriptor | undefined>();
		for (const key of keys) {
			previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
			const value = key === 'window' ? window : (window as unknown as Record<string, unknown>)[key];
			if (value !== undefined) {
				Object.defineProperty(globalThis, key, {
					value,
					configurable: true,
					writable: true
				});
			}
		}
		try {
			const { default: mermaid } = await import('mermaid');
			// happy-dom's DOMPurify integration returns empty SVG at securityLevel strict;
			// use loose only to generate a genuine Mermaid SVG fixture, then harden it with
			// the same production allowlist (production config is still verified as strict).
			mermaid.initialize({
				...MERMAID_INIT_OPTIONS,
				securityLevel: 'loose'
			});
			const { svg } = await mermaid.render(
				'mermaid-harden-test',
				'flowchart LR\n  A[Hello] --> B[World]'
			);
			expect(svg.length).toBeGreaterThan(1000);
			expect(svg).toContain('<style');
			expect(svg).not.toMatch(/foreignObject/i);

			const parsed = new window.DOMParser().parseFromString(svg, 'image/svg+xml');
			const root = parsed.documentElement;
			hardenSvgElement(root as unknown as Element);

			const styleText = root.querySelector('style')?.textContent ?? '';
			expect(styleText).toContain('.node rect');
			expect(styleText).toMatch(/fill:\s*#ffffff/i);
			expect(styleText).toMatch(/stroke:\s*#28253d/i);
			expect(styleText).toMatch(/\.label text[^{]*\{[^}]*fill:\s*#28253d/i);
			expect(styleText).not.toContain('@keyframes');
			expect(root.querySelectorAll('rect').length).toBeGreaterThan(0);
			expect(root.textContent).toContain('Hello');
			expect(root.textContent).toContain('World');
		} finally {
			await window.close();
			for (const key of keys) {
				const descriptor = previous.get(key);
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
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
