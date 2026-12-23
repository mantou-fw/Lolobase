import { describe, expect, it } from 'vitest';
import {
	shouldHandlePublicMcpDelete,
	sendPublicMcpMethodNotAllowed
} from '../../../../scripts/start-guard.mjs';

function fakeResponse() {
	const headers = new Map<string, string>();
	let body = '';
	return {
		statusCode: 200,
		setHeader(name: string, value: string) {
			headers.set(name.toLowerCase(), value);
		},
		end(chunk?: string) {
			body = chunk ?? '';
		},
		headers,
		get body() {
			return body;
		}
	};
}

describe('G2-P1-M-01 public MCP DELETE pre-SvelteKit guard', () => {
	it('matches only DELETE on /w/{workspace}/mcp (with optional trailing slash/query)', () => {
		expect(shouldHandlePublicMcpDelete('DELETE', '/w/default/mcp')).toBe(true);
		expect(shouldHandlePublicMcpDelete('DELETE', '/w/org-b/mcp/')).toBe(true);
		expect(shouldHandlePublicMcpDelete('DELETE', '/w/default/mcp?x=1')).toBe(true);
		expect(shouldHandlePublicMcpDelete('GET', '/w/default/mcp')).toBe(false);
		expect(shouldHandlePublicMcpDelete('POST', '/w/default/mcp')).toBe(false);
		expect(shouldHandlePublicMcpDelete('DELETE', '/w/default/mcp/extra')).toBe(false);
		expect(shouldHandlePublicMcpDelete('DELETE', '/_mcp')).toBe(false);
		expect(shouldHandlePublicMcpDelete('DELETE', '/w/default/pages/mcp')).toBe(false);
		expect(shouldHandlePublicMcpDelete('DELETE', undefined)).toBe(false);
	});

	it('emits 405 with Allow and no-store/nosniff headers', () => {
		const response = fakeResponse();
		sendPublicMcpMethodNotAllowed(response);
		expect(response.statusCode).toBe(405);
		expect(response.headers.get('allow')).toBe('GET, POST, OPTIONS');
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(response.headers.get('x-content-type-options')).toBe('nosniff');
		expect(response.headers.get('content-type')).toContain('text/plain');
		expect(response.body).toBe('Method not allowed');
	});
});
