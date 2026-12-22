import { describe, expect, it, vi } from 'vitest';
import { fetchKrokiSvg, sanitizeKrokiSvg } from './diagram.service.js';
import { GET as getKrokiSvg } from '../../../routes/_api/diagrams/kroki/[type]/[payload]/+server.js';

describe('Kroki server-side SVG sanitizer and route', () => {
	it('removes dangerous SVG elements, attributes, SMIL and CSS payloads', () => {
		const payload = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" onload="alert(1)">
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
				#label text { fill: #333333; color: #333333; }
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
		expect(sanitized).not.toContain('#bad-entity');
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
				params: { type: 'graphviz', payload: 'abc123' },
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
		} finally {
			fetchSpy.mockRestore();
		}

		const failSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
		try {
			const handler = getKrokiSvg as unknown as (event: {
				params: { type: string; payload: string };
				getClientAddress: () => string;
			}) => Promise<Response>;
			const response = await handler({
				params: { type: 'graphviz', payload: 'abc123' },
				getClientAddress: () => '198.51.100.2'
			});
			expect(response.status).toBe(200);
			expect(response.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
			expect(response.headers.get('x-content-type-options')).toBe('nosniff');
			expect(response.headers.get('cache-control')).toBe('no-store');
			const body = await response.text();
			expect(body).toContain('unavailable');
			expect(body).not.toContain('<script');
		} finally {
			failSpy.mockRestore();
		}
	});
});
