import { describe, expect, it, vi } from 'vitest';
import { fetchKrokiSvg, sanitizeKrokiSvg } from './diagram.service.js';
import { GET as getKrokiSvg } from '../../../routes/_api/diagrams/kroki/[type]/[payload]/+server.js';
import { resetRouteRateLimitsForTests } from '../security/route-limits.js';

describe('Kroki server-side SVG sanitizer and route', () => {
	it('removes dangerous SVG elements, attributes, SMIL and CSS payloads', () => {
		const payload = `<svg xmlns="http://www.w3.org/2000/svg" id="diagram" viewBox="0 0 100 100" onload="alert(1)">
			<script>alert(1)</script>
			<script/>
			<foreignObject><div><img src="x" onerror="alert(2)" /></div></foreignObject>
			<iframe src="javascript:alert(3)"></iframe>
			<animate attributeName="href" values="javascript:alert(4)" />
			<animateTransform attributeName="transform" type="rotate" />
			<set attributeName="onmouseover" to="alert(5)" />
			<use href="https://evil.example/x.svg#a" />
			<image href="https://evil.example/a.png" />
			<foreignObject><text>bad-label</text></foreignObject>
			<a href="javascript:alert(6)" onclick="alert(7)"><text>Click me</text></a>
			<rect id="bad-entity" width="1" height="1" fill="java&#10;script:alert(8)" />
			<rect id="bad-js" width="1" height="1" fill="javascript:alert(9)" />
			<rect id="bad-url" width="1" height="1" fill="url(https://evil.example/x.svg)" />
			<style>
				#diagram rect { fill: #ECECFF; stroke: #9370DB; stroke-width: 1px; }
				#diagram #label text { fill: #333333; color: #333333; }
				#diagram .node > path { fill: #112233; }
				#diagram rect[data-look="neo"] { stroke: #445566 !important; }
				#diagram [id$="-arrowhead"] path { fill: #778899; }
				body { display: none; }
				html { opacity: 0.25; }
				* { fill: red; }
				:root { --host-color: red; }
				#host-id { display: none; }
				@import url(https://evil.example/style.css);
				#evil { fill: url(http://evil.example); background: url(https://evil.example); }
				#expr { fill: expression(alert(1)); behavior: url(x.htc); -moz-binding: url(y.xml); }
				#js { fill: javascript:alert(1); stroke: data:image/svg+xml,AAAA; }
			</style>
			<style>rect { fill: </style><script>alert(10)</script>
			<rect id="safe" width="10" height="10" fill="#ECECFF" stroke="#9370DB" style="fill: #ECECFF; stroke: #9370DB; background: url(http://evil.example)" />
			<text x="10" y="20" fill="#333333">Safe label</text>
		</svg>`;

		const sanitized = sanitizeKrokiSvg(payload);
		expect(sanitized).toContain('<svg');
		expect(sanitized).toContain('viewBox="0 0 100 100"');
		for (const forbiddenTag of [
			'<script',
			'<foreignObject',
			'<foreignobject',
			'<iframe',
			'<animate',
			'<animateTransform',
			'<set',
			'<use',
			'<image',
			'<a ',
			'onload=',
			'onclick=',
			'onerror='
		]) {
			expect(sanitized).not.toContain(forbiddenTag);
		}
		expect(sanitized).not.toContain('javascript:');
		expect(sanitized).not.toContain('alert(');
		expect(sanitized).not.toContain('@import');
		expect(sanitized).not.toContain('url(http');
		expect(sanitized).not.toContain('url(https');
		expect(sanitized).not.toContain('expression');
		expect(sanitized).not.toContain('data:');
		expect(sanitized).not.toContain('behavior');
		expect(sanitized).not.toContain('-moz-binding');
		expect(sanitized).not.toContain('bad-label');
		expect(sanitized).toContain('Click me');
		expect(sanitized).toContain('Safe label');
		expect(sanitized).toContain('fill="#ECECFF"');
		expect(sanitized).toContain('stroke="#9370DB"');
		expect(sanitized).toContain('fill: #ECECFF');
		expect(sanitized).toContain('stroke: #9370DB');
		expect(sanitized).toContain('fill: #333333');
		expect(sanitized).toContain('fill: #112233');
		expect(sanitized).toContain('stroke: #445566 !important');
		expect(sanitized).toContain('fill: #778899');
		expect(sanitized).not.toContain('#host-id');
		expect(sanitized).not.toContain('body {');
		expect(sanitized).not.toContain('html {');
		expect(sanitized).not.toContain('* {');
		expect(sanitized).not.toContain(':root');
		expect(sanitized).toMatch(/id="kroki-svg-[0-9a-f]{16}"/);
		expect(sanitized).not.toContain('id="diagram"');
		expect(sanitized).not.toContain('#bad-entity');
	});

	it('preserves camelCase gradients/clips/filters/markers with scoped CSS attributes', () => {
		const payload = `<svg xmlns="http://www.w3.org/2000/svg" id="plantuml-root" viewBox="0 0 100 100">
			<defs>
				<linearGradient id="lg" gradientUnits="userSpaceOnUse" gradientTransform="rotate(45)" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" /></linearGradient>
				<radialGradient id="rg" gradientUnits="objectBoundingBox" spreadMethod="pad"><stop offset="1" stop-color="#000" /></radialGradient>
				<clipPath id="cp" clipPathUnits="userSpaceOnUse"><rect x="0" y="0" width="50" height="50" /></clipPath>
				<marker id="mk" markerUnits="userSpaceOnUse" markerWidth="6" markerHeight="6" refX="3" refY="3" orient="auto" data-edge="a->b"><path d="M0 0 L6 3 L0 6 z" /></marker>
				<filter id="fl" filterUnits="userSpaceOnUse"><feDropShadow dx="1" dy="2" stdDeviation="2" flood-color="#000000" lighting-color="#abcdef" azimuth="45" elevation="30" /></filter>
				<pattern id="pt" patternUnits="userSpaceOnUse" patternTransform="rotate(10)" width="4" height="4" />
			</defs>
			<style>
				#plantuml-root .node > path { fill: #112233; }
				svg text { fill: #445566; }
				#plantuml-root [id$="-arrowhead"] path { fill: #778899; }
				body { display: none; }
			</style>
			<rect width="100" height="100" fill="url(#lg)" filter="url(#fl)" clip-path="url(#cp)" />
			<text x="10" y="20">Label</text>
			<use href="https://evil.example/x.svg#a" />
		</svg>`;

		const sanitized = sanitizeKrokiSvg(payload);
		for (const expected of [
			'<linearGradient',
			'<radialGradient',
			'<clipPath',
			'<marker',
			'<filter',
			'<feDropShadow',
			'<pattern',
			'gradientUnits="userSpaceOnUse"',
			'gradientTransform="rotate(45)"',
			'spreadMethod="pad"',
			'clipPathUnits="userSpaceOnUse"',
			'markerUnits="userSpaceOnUse"',
			'markerWidth="6"',
			'markerHeight="6"',
			'refX="3"',
			'refY="3"',
			'patternUnits="userSpaceOnUse"',
			'patternTransform="rotate(10)"',
			'filterUnits="userSpaceOnUse"',
			'stdDeviation="2"',
			'flood-color="#000000"',
			'lighting-color="#abcdef"',
			'azimuth="45"',
			'elevation="30"',
			'data-edge="a-&gt;b"',
			'fill="url(#lg)"',
			'filter="url(#fl)"',
			'clip-path="url(#cp)"'
		]) {
			expect(sanitized, expected).toContain(expected);
		}
		expect(sanitized).not.toContain('<use');
		expect(sanitized).not.toContain('evil.example');
		const rootId = /<svg[^>]*\bid="([^"]+)"/.exec(sanitized)?.[1] ?? '';
		expect(rootId).toMatch(/^kroki-svg-[0-9a-f]{16}$/);
		expect(sanitized).toContain(`#${rootId} .node > path`);
		expect(sanitized).toContain(`#${rootId} text`);
		expect(sanitized).toContain(`#${rootId} [id$="-arrowhead"] path`);
		expect(sanitized).not.toContain('body {');
	});

	it('rejects invalid SVG roots and oversized renderer responses', async () => {
		expect(sanitizeKrokiSvg('<html><script>alert(1)</script></html>')).toBe('');
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			new Response('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1" /></svg>', {
				status: 200,
				headers: { 'content-type': 'image/svg+xml' }
			})
		);
		try {
			const svg = await fetchKrokiSvg('graphviz', 'abc123');
			expect(svg).toContain('<svg');
			expect(fetchSpy).toHaveBeenCalledOnce();
		} finally {
			fetchSpy.mockRestore();
		}

		const hugeSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			new Response('x'.repeat(2_000_001), {
				status: 200,
				headers: { 'content-type': 'image/svg+xml' }
			})
		);
		try {
			await expect(fetchKrokiSvg('graphviz', 'abc123')).rejects.toThrow(/too large/i);
		} finally {
			hugeSpy.mockRestore();
		}
	});

	it('serves anonymous sanitized SVG with CSP/sandbox headers and safe fallback', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			new Response(
				'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="10" height="10" fill="#fff" /></svg>',
				{ status: 200, headers: { 'content-type': 'image/svg+xml' } }
			)
		);
		try {
			const handler = getKrokiSvg as unknown as (event: {
				params: { type: string; payload: string };
				getClientAddress: () => string;
			}) => Promise<Response>;
			const response = await handler({
				params: { type: 'graphviz', payload: 'ok123' },
				getClientAddress: () => '198.51.100.1'
			});
			expect(response.status).toBe(200);
			expect(response.headers.get('content-type')).toContain('image/svg+xml');
			expect(response.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
			expect(response.headers.get('x-content-type-options')).toBe('nosniff');
			expect(response.headers.get('content-disposition')).toContain('inline');
			expect(response.headers.get('cache-control')).toContain('public');
			const body = await response.text();
			expect(body).toContain('<svg');
			expect(body).not.toContain('<script');
			expect(body).not.toContain('alert(1)');
			expect(fetchSpy).toHaveBeenCalledTimes(1);

			const cachedResponse = await handler({
				params: { type: 'graphviz', payload: 'ok123' },
				getClientAddress: () => '198.51.100.3'
			});
			expect(cachedResponse.status).toBe(200);
			expect(await cachedResponse.text()).toBe(body);
			expect(fetchSpy).toHaveBeenCalledTimes(1);
		} finally {
			fetchSpy.mockRestore();
		}

		const failSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockRejectedValue(new Error('secret-upstream-detail'));
		try {
			const handler = getKrokiSvg as unknown as (event: {
				params: { type: string; payload: string };
				getClientAddress: () => string;
			}) => Promise<Response>;
			const response = await handler({
				params: { type: 'graphviz', payload: 'fail456' },
				getClientAddress: () => '198.51.100.2'
			});
			expect(response.status).toBe(200);
			expect(response.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
			expect(response.headers.get('x-content-type-options')).toBe('nosniff');
			expect(response.headers.get('cache-control')).toBe('no-store');
			const body = await response.text();
			expect(body).toContain('unavailable');
			expect(body).not.toContain('secret-upstream-detail');
			expect(body).not.toContain('<script');
		} finally {
			failSpy.mockRestore();
		}
	});

	it('rate limits with plain headers and no SVG Content-Disposition', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			new Response('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1" /></svg>', {
				status: 200,
				headers: { 'content-type': 'image/svg+xml' }
			})
		);
		try {
			const handler = getKrokiSvg as unknown as (event: {
				params: { type: string; payload: string };
				getClientAddress: () => string;
			}) => Promise<Response>;
			for (let index = 0; index < 60; index += 1) {
				const response = await handler({
					params: { type: 'graphviz', payload: 'rate789' },
					getClientAddress: () => '198.51.100.250'
				});
				expect(response.status).toBe(200);
			}
			const limited = await handler({
				params: { type: 'graphviz', payload: 'rate789' },
				getClientAddress: () => '198.51.100.250'
			});
			expect(limited.status).toBe(429);
			expect(limited.headers.get('content-type')).toContain('text/plain');
			expect(limited.headers.get('content-disposition')).toBeNull();
			expect(limited.headers.get('cache-control')).toBe('no-store');
			expect(limited.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
			expect(limited.headers.get('retry-after')).toBe('60');
		} finally {
			fetchSpy.mockRestore();
			resetRouteRateLimitsForTests();
		}
	});

	it('caches by normalized Kroki type and reprocesses expired cache entries', async () => {
		resetRouteRateLimitsForTests();
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			new Response('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1" /></svg>', {
				status: 200,
				headers: { 'content-type': 'image/svg+xml' }
			})
		);
		const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(5_000_000);
		try {
			const handler = getKrokiSvg as unknown as (event: {
				params: { type: string; payload: string };
				getClientAddress: () => string;
			}) => Promise<Response>;
			const viaAlias = await handler({
				params: { type: 'dot', payload: 'alias123' },
				getClientAddress: () => '203.0.113.20'
			});
			expect(viaAlias.status).toBe(200);
			const firstBody = await viaAlias.text();
			expect(fetchSpy).toHaveBeenCalledTimes(1);
			const viaCanonical = await handler({
				params: { type: 'graphviz', payload: 'alias123' },
				getClientAddress: () => '203.0.113.21'
			});
			expect(viaCanonical.status).toBe(200);
			expect(await viaCanonical.text()).toBe(firstBody);
			expect(fetchSpy).toHaveBeenCalledTimes(1);

			nowSpy.mockReturnValue(5_000_000 + 5 * 60_000 + 1);
			const afterExpiry = await handler({
				params: { type: 'graphviz', payload: 'alias123' },
				getClientAddress: () => '203.0.113.22'
			});
			expect(afterExpiry.status).toBe(200);
			expect(fetchSpy).toHaveBeenCalledTimes(2);
		} finally {
			nowSpy.mockRestore();
			fetchSpy.mockRestore();
			resetRouteRateLimitsForTests();
		}
	});

	it('sets Retry-After to the remaining window seconds', async () => {
		resetRouteRateLimitsForTests();
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			new Response('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1" /></svg>', {
				status: 200,
				headers: { 'content-type': 'image/svg+xml' }
			})
		);
		const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(10_000_000);
		try {
			const handler = getKrokiSvg as unknown as (event: {
				params: { type: string; payload: string };
				getClientAddress: () => string;
			}) => Promise<Response>;
			for (let index = 0; index < 60; index += 1) {
				const response = await handler({
					params: { type: 'graphviz', payload: 'retry123' },
					getClientAddress: () => '203.0.113.30'
				});
				expect(response.status).toBe(200);
			}
			nowSpy.mockReturnValue(10_000_000 + 30_000);
			const limited = await handler({
				params: { type: 'graphviz', payload: 'retry123' },
				getClientAddress: () => '203.0.113.30'
			});
			expect(limited.status).toBe(429);
			expect(limited.headers.get('retry-after')).toBe('30');
		} finally {
			nowSpy.mockRestore();
			fetchSpy.mockRestore();
			resetRouteRateLimitsForTests();
		}
	});

	it('keeps active client rate-limit buckets when many distinct clients arrive', async () => {
		resetRouteRateLimitsForTests();
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			new Response('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1" /></svg>', {
				status: 200,
				headers: { 'content-type': 'image/svg+xml' }
			})
		);
		try {
			const handler = getKrokiSvg as unknown as (event: {
				params: { type: string; payload: string };
				getClientAddress: () => string;
			}) => Promise<Response>;
			for (let index = 0; index < 60; index += 1) {
				const response = await handler({
					params: { type: 'graphviz', payload: 'lru123' },
					getClientAddress: () => '10.0.0.1'
				});
				expect(response.status).toBe(200);
			}
			for (let index = 0; index < 600; index += 1) {
				await handler({
					params: { type: 'graphviz', payload: 'lru123' },
					getClientAddress: () =>
						`10.1.${Math.floor(index / 250)}.${(index % 250) + 1}`
				});
			}
			const active = await handler({
				params: { type: 'graphviz', payload: 'lru123' },
				getClientAddress: () => '10.0.0.1'
			});
			expect(active.status).toBe(429);
			expect(active.headers.get('content-disposition')).toBeNull();
		} finally {
			fetchSpy.mockRestore();
			resetRouteRateLimitsForTests();
		}
	});
});
