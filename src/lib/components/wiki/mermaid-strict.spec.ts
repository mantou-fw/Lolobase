import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';
import { MERMAID_INIT_OPTIONS } from '../../domain/diagram/mermaid-config.js';
import { hardenSvgElement } from './svg-sanitize.js';

const STRICT_DIAGRAMS = {
	flowchart:
		'flowchart LR\n  A[Hello] --> B[World]\n  classDef red fill:#ff0000,stroke:#00ff00,color:#0000ff,stroke-width:2px\n  class A red\n  style B fill:#123456,stroke:#abcdef,color:#fedcba',
	gantt:
		'gantt\n  title Test Gantt\n  dateFormat YYYY-MM-DD\n  section A\n  Task 1 :done, a1, 2024-01-01, 2d\n  Task 2 :active, a2, 2024-01-03, 2d\n  Task 3 :crit, done, c1, 2024-01-05, 2d\n  Task 4 :crit, active, c2, 2024-01-07, 2d\n  Task 5 : 2024-01-09, 2d\n  Milestone :milestone, m1, 2024-01-11, 0d',
	sequence:
		'sequenceDiagram\n  actor Alice\n  participant Bob\n  Alice->>Bob: Hello\n  activate Bob\n  Bob-->>Alice: Hi\n  deactivate Bob',
	classDiagram:
		'classDiagram\n  class Animal {\n    +String name\n    +eat()\n  }\n  class Dog\n  Animal <|-- Dog\n  classDef red fill:#ff0000,stroke:#00ff00,color:#0000ff\n  class Dog red',
	state:
		'stateDiagram-v2\n  [*] --> Still\n  Still --> [*]\n  Still --> Moving: move\n  Moving --> Still: stop',
	pie: 'pie title Pets\n  "Dogs" : 386\n  "Cats" : 85\n  "Rats" : 15'
} as const;

function hardenFixture(window: Window, svg: string) {
	const parsed = new window.DOMParser().parseFromString(svg, 'image/svg+xml');
	expect(parsed.querySelector('parsererror')).toBeNull();
	const root = parsed.documentElement!;
	expect(root.nodeName.toLowerCase()).toBe('svg');
	hardenSvgElement(root as unknown as Element);
	return {
		root,
		styleText: root.querySelector('style')?.textContent ?? '',
		markup: root.outerHTML
	};
}

function decodeHtmlEntities(value: string): string {
	return value
		.replace(/&#(x?)([0-9a-f]+);/gi, (match, hex: string, digits: string) => {
			const code = Number.parseInt(digits, hex ? 16 : 10);
			return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
				? String.fromCodePoint(code)
				: match;
		})
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&amp;/g, '&');
}

function findChrome(): string {
	const candidates = [
		process.env.CHROME_PATH,
		'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
		'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
		'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
		'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
		'/usr/bin/google-chrome',
		'/usr/bin/chromium',
		'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
	].filter((candidate): candidate is string => Boolean(candidate));
	return candidates.find((candidate) => existsSync(candidate)) ?? '';
}

const chromePath = findChrome();
const require = createRequire(import.meta.url);
const mermaidMinJsPath = path.join(
	path.dirname(require.resolve('mermaid/package.json')),
	'dist',
	'mermaid.min.js'
);

async function runHeadlessChrome(html: string, timeoutMs = 45_000): Promise<string> {
	const server = http.createServer((request, response) => {
		if (request.url === '/mermaid.min.js') {
			response.writeHead(200, { 'content-type': 'application/javascript' });
			response.end(readFileSync(mermaidMinJsPath));
			return;
		}
		response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
		response.end(html);
	});
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => resolve());
	});
	const port = (server.address() as { port: number }).port;
	const profile = mkdtempSync(path.join(os.tmpdir(), 'lolobase-chrome-'));
	try {
		const child = spawn(
			chromePath,
			[
				'--headless=new',
				'--disable-gpu',
				'--no-sandbox',
				`--user-data-dir=${profile}`,
				'--virtual-time-budget=20000',
				'--dump-dom',
				`http://127.0.0.1:${port}/`
			],
			{ stdio: ['ignore', 'pipe', 'pipe'] }
		);
		let stdout = '';
		let stderr = '';
		child.stdout.on('data', (chunk) => {
			stdout += chunk.toString();
		});
		child.stderr.on('data', (chunk) => {
			stderr += chunk.toString();
		});
		const exitCode = await new Promise<number | null>((resolve, reject) => {
			const timer = setTimeout(() => {
				child.kill();
				reject(new Error('Headless Chrome timed out'));
			}, timeoutMs);
			child.once('error', (error) => {
				clearTimeout(timer);
				reject(error);
			});
			child.once('close', (code) => {
				clearTimeout(timer);
				resolve(code);
			});
		});
		if (exitCode !== 0) {
			throw new Error(`Headless Chrome exited with ${exitCode}: ${stderr.slice(0, 400)}`);
		}
		const match = /<pre id="result">([\s\S]*?)<\/pre>/.exec(stdout);
		if (!match) throw new Error('Headless Chrome result element missing');
		return decodeHtmlEntities(match[1]!);
	} finally {
		server.closeAllConnections?.();
		await new Promise<void>((resolve) => server.close(() => resolve()));
		rmSync(profile, { recursive: true, force: true });
	}
}

describe('Mermaid production-strict SVG hardening regressions', () => {
	it('preserves gantt !important label contrast and scoped colors in committed strict Mermaid output', async () => {
		const fixtures = JSON.parse(
			await readFile(path.resolve('src/lib/components/wiki/fixtures/mermaid-strict.json'), 'utf8')
		) as Record<keyof typeof STRICT_DIAGRAMS, string>;
		const window = new Window();
		try {
			for (const [name, svg] of Object.entries(fixtures)) {
				const hardened = hardenFixture(window, svg);
				expect(hardened.root.getAttribute('id'), name).toBeTruthy();
				expect(hardened.styleText, name).not.toContain('@keyframes');
				const rootId = hardened.root.getAttribute('id')!;
				for (const line of hardened.styleText.split('\n').filter(Boolean)) {
					expect(line.startsWith(`#${rootId}`), `${name}: ${line.slice(0, 120)}`).toBe(true);
				}
			}

			const gantt = hardenFixture(window, fixtures.gantt);
			expect(gantt.styleText).toMatch(
				/\.doneText0[^{}]*\{[^{}]*fill:\s*black\s*!important/i
			);
			expect(gantt.styleText).toMatch(
				/\.activeText0[^{}]*\{[^{}]*fill:\s*black\s*!important/i
			);
			expect(gantt.styleText).toMatch(
				/\.doneCritText0[^{}]*\{[^{}]*fill:\s*black\s*!important/i
			);
			expect(gantt.styleText).toMatch(/\.taskText0[^{}]*\{[^{}]*fill:\s*white/i);
			expect(gantt.styleText).toMatch(
				/\.milestone[^{}]*\{[^{}]*transform:\s*rotate\(45deg\)\s+scale\(0\.8,0\.8\)/i
			);

			const flowchart = hardenFixture(window, fixtures.flowchart);
			const flowStyles = [...flowchart.root.querySelectorAll('[style]')]
				.map((element) => element.getAttribute('style') ?? '')
				.join(' | ');
			expect(flowStyles).toContain('fill: #ff0000 !important');
			expect(flowStyles).toContain('stroke: #00ff00 !important');
			expect(flowStyles).toContain('color: #0000ff !important');
			expect(flowStyles).toContain('fill: #123456 !important');
			expect(flowStyles).toContain('stroke: #abcdef !important');
			expect(flowchart.root.querySelector('[data-look="neo"]')).not.toBeNull();
			expect(flowchart.styleText).toContain('path:nth-of-type(2)');
			const flowMarkers = [...flowchart.root.querySelectorAll('marker')];
			expect(flowMarkers.length).toBeGreaterThan(0);
			expect(flowMarkers.some((marker) => marker.getAttribute('markerUnits') === 'userSpaceOnUse')).toBe(
				true
			);
			expect(flowchart.root.querySelector('filter')).not.toBeNull();
			expect(flowchart.root.querySelector('feDropShadow')).not.toBeNull();

			const sequence = hardenFixture(window, fixtures.sequence);
			expect(sequence.styleText).toContain('.actor');
			expect(sequence.styleText).toMatch(/fill:\s*#ffffff/i);
			expect(sequence.styleText).toMatch(/stroke:\s*#28253d/i);
			expect(sequence.styleText).toContain('[id$="-arrowhead"] path');
			const sequenceStyles = [...sequence.root.querySelectorAll('[style]')]
				.map((element) => element.getAttribute('style') ?? '')
				.join(' | ');
			expect(sequenceStyles).toContain('stroke: rgb(45, 212, 191)');
			expect(sequenceStyles).toContain('fill: rgb(240, 253, 250)');
			expect(sequence.root.querySelector('[data-look="neo"]')).not.toBeNull();

			const classDiagram = hardenFixture(window, fixtures.classDiagram);
			const markers = [...classDiagram.root.querySelectorAll('marker')];
			expect(markers.length).toBeGreaterThan(0);
			expect(
				markers.some(
					(marker) =>
						(marker.getAttribute('id') ?? '').endsWith('extensionStart') &&
						marker.getAttribute('markerUnits') === 'userSpaceOnUse'
				)
			).toBe(true);
			expect(classDiagram.styleText).toContain('[id$="-extensionStart"]');
			expect(classDiagram.styleText).toContain('fill: transparent !important');
			expect(classDiagram.styleText).toContain('stroke: #000000 !important');

			const state = hardenFixture(window, fixtures.state);
			expect(state.styleText).toContain('.statediagram-cluster');
			expect(state.styleText).toContain('fill:');
			expect(state.styleText).toMatch(/rx:\s*5px/i);
			expect(state.styleText).toMatch(/ry:\s*5px/i);

			const pie = hardenFixture(window, fixtures.pie);
			expect(pie.styleText).toContain('.slice');
			expect(pie.styleText).toMatch(/fill:\s*#333/i);
		} finally {
			await window.close();
		}
	});

	it.skipIf(!chromePath)(
		'renders production-strict Mermaid diagrams in headless Chrome and keeps computed styles after hardenSvgElement',
		async () => {
			const renderData = Buffer.from(
				JSON.stringify({
					diagrams: STRICT_DIAGRAMS,
					init: MERMAID_INIT_OPTIONS
				})
			).toString('base64');
			const renderHtml = `<!doctype html><html><body><pre id="result"></pre><script src="/mermaid.min.js"></script><script>
(async () => {
  const result = document.getElementById('result');
  try {
    const data = JSON.parse(atob('${renderData}'));
    mermaid.initialize(data.init);
    const results = {};
    for (const [name, source] of Object.entries(data.diagrams)) {
      const rendered = await mermaid.render('m-' + name, source);
      results[name] = rendered.svg;
    }
    result.textContent = JSON.stringify({ ok: true, results });
  } catch (error) {
    result.textContent = JSON.stringify({ ok: false, error: String(error && error.stack || error) });
  }
})();
</script></body></html>`;
			const renderResult = JSON.parse(await runHeadlessChrome(renderHtml)) as {
				ok: boolean;
				error?: string;
				results?: Record<keyof typeof STRICT_DIAGRAMS, string>;
			};
			expect(renderResult.ok, renderResult.error).toBe(true);
			expect(Object.keys(renderResult.results ?? {}).sort()).toEqual(
				Object.keys(STRICT_DIAGRAMS).sort()
			);
			expect(MERMAID_INIT_OPTIONS).toMatchObject({
				securityLevel: 'strict',
				htmlLabels: false
			});

			const window = new Window();
			const hardened: Record<string, string> = {};
			try {
				for (const [name, svg] of Object.entries(renderResult.results!)) {
					expect(svg.length, name).toBeGreaterThan(1000);
					expect(svg, name).not.toMatch(/foreignObject/i);
					expect(svg, name).toContain('<style');
					const result = hardenFixture(window, svg);
					expect(result.styleText, name).toContain(`#${result.root.getAttribute('id')}`);
					hardened[name] = result.markup;
				}
			} finally {
				await window.close();
			}

			const hardenedData = Buffer.from(JSON.stringify(hardened)).toString('base64');
			const probeHtml = `<!doctype html><html><body>
<div id="host-probe" class="node">Host</div>
<div id="mount"></div>
<pre id="result"></pre>
<script>
const data = JSON.parse(atob('${hardenedData}'));
const mount = document.getElementById('mount');
for (const [name, svg] of Object.entries(data)) {
  const host = document.createElement('div');
  host.id = name + '-host';
  host.innerHTML = svg;
  mount.appendChild(host);
}
const pick = (root, selector) => {
  const el = root.querySelector(selector);
  if (!el) return null;
  const cs = getComputedStyle(el);
  return { tag: el.tagName, fill: cs.fill, stroke: cs.stroke, color: cs.color, display: cs.display, opacity: cs.opacity, transform: cs.transform, rx: cs.rx, ry: cs.ry };
};
const pickEl = (el) => {
  if (!el) return null;
  const cs = getComputedStyle(el);
  return { tag: el.tagName, fill: cs.fill, stroke: cs.stroke, color: cs.color, display: cs.display, opacity: cs.opacity, transform: cs.transform, rx: cs.rx, ry: cs.ry };
};
const gantt = document.getElementById('gantt-host');
const flow = document.getElementById('flowchart-host');
const seq = document.getElementById('sequence-host');
const cls = document.getElementById('classDiagram-host');
const stateHost = document.getElementById('state-host');
const pie = document.getElementById('pie-host');
const flowNodes = flow.querySelectorAll('g.node');
const results = {
  gantt: {
    doneText: pick(gantt, '[class~="doneText0"]'),
    activeText: pick(gantt, '[class~="activeText0"]'),
    doneCritText: pick(gantt, '[class~="doneCritText0"]'),
    activeCritText: pick(gantt, '[class~="activeCritText0"]'),
    doneRect: pick(gantt, 'rect.done0'),
    activeRect: pick(gantt, 'rect.active0'),
    doneCritRect: pick(gantt, 'rect.doneCrit0'),
    milestone: pick(gantt, '.milestone')
  },
  flowchart: {
    redRect: pick(flow, '.red rect'),
    redLabel: pick(flow, '.red .label'),
    styledRect: pickEl(flowNodes[1] ? flowNodes[1].querySelector('rect') : null)
  },
  sequence: {
    actorRect: pick(seq, 'rect.actor'),
    actorText: pick(seq, 'text.actor')
  },
  classDiagram: {
    markerCount: cls.querySelectorAll('marker').length,
    extensionUnits: cls.querySelector('marker[id$="extensionStart"]')?.getAttribute('markerUnits') ?? null
  },
  pie: { slice: pick(pie, '.slice') },
  state: { basicRect: pick(stateHost, '.statediagram-state rect.basic') },
  host: pick(document, '#host-probe')
};
document.getElementById('result').textContent = JSON.stringify({ ok: true, results });
</script></body></html>`;
			const probeResult = JSON.parse(await runHeadlessChrome(probeHtml)) as {
				ok: boolean;
				results: Record<string, Record<string, { fill?: string; stroke?: string; color?: string; display?: string; opacity?: string } | null>>;
			};
			expect(probeResult.ok).toBe(true);
			const { gantt, flowchart, sequence, classDiagram, pie, state, host } =
				probeResult.results as Record<
					string,
					Record<
						string,
						{
							fill?: string;
							stroke?: string;
							color?: string;
							display?: string;
							opacity?: string;
							transform?: string;
							rx?: string;
							ry?: string;
						} | null
					>
				>;
			for (const key of ['doneText', 'activeText', 'doneCritText', 'activeCritText']) {
				expect(gantt[key]?.fill, `gantt ${key}`).toBe('rgb(0, 0, 0)');
			}
			for (const key of ['doneRect', 'activeRect', 'doneCritRect']) {
				expect(gantt[key]?.fill, `gantt ${key}`).not.toBe('rgb(0, 0, 0)');
				expect(gantt[key]?.fill, `gantt ${key}`).not.toBe('rgb(255, 255, 255)');
			}
			expect(flowchart.redRect?.fill).toBe('rgb(255, 0, 0)');
			expect(flowchart.redRect?.stroke).toBe('rgb(0, 255, 0)');
			expect(flowchart.redLabel?.color).toBe('rgb(0, 0, 255)');
			expect(flowchart.styledRect?.fill).toBe('rgb(18, 52, 86)');
			expect(flowchart.styledRect?.stroke).toBe('rgb(171, 205, 239)');
			expect(sequence.actorRect?.fill).toBe('rgb(240, 253, 250)');
			expect(sequence.actorRect?.stroke).toBe('rgb(45, 212, 191)');
			expect(sequence.actorText).not.toBeNull();
			expect(classDiagram.markerCount).toBeGreaterThan(0);
			expect(classDiagram.extensionUnits).toBe('userSpaceOnUse');
			expect(pie.slice?.fill).toBe('rgb(51, 51, 51)');
			expect(gantt.milestone?.transform).not.toBe('none');
			expect(state.basicRect?.rx).toBe('5px');
			expect(state.basicRect?.ry).toBe('5px');
			expect(host?.display).not.toBe('none');
			expect(host?.opacity).toBe('1');
		},
		90_000
	);
});
