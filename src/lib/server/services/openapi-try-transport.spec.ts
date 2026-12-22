import { readFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPinnedLookup, performPinnedHttpRequest } from './openapi-try.service.js';

const fixtureDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const CERT_PATH = path.join(fixtureDir, 'test-cert.pem');
const KEY_PATH = path.join(fixtureDir, 'test-key.pem');

interface RequestSnapshot {
	method: string;
	url: string;
	host: string;
	body: string;
	header: string;
}

function startServer(server: http.Server): Promise<number> {
	return new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			server.off('error', reject);
			resolve((server.address() as AddressInfo).port);
		});
	});
}

function closeServer(server: http.Server | https.Server): Promise<void> {
	server.closeAllConnections?.();
	return new Promise((resolve) => server.close(() => resolve()));
}

describe('H-1 pinned HTTP/HTTPS transport', () => {
	let ipv4Server: http.Server;
	let ipv4Port = 0;
	let ipv6Server: http.Server;
	let ipv6Port = 0;
	let httpsServer: https.Server;
	let httpsPort = 0;

	beforeAll(async () => {
		ipv4Server = http.createServer((request, response) => {
			const chunks: Buffer[] = [];
			request.on('data', (chunk: Buffer) => chunks.push(chunk));
			request.on('end', () => {
				const snapshot: RequestSnapshot = {
					method: request.method ?? '',
					url: request.url ?? '',
					host: request.headers.host ?? '',
					body: Buffer.concat(chunks).toString('utf8'),
					header: String(request.headers['x-custom'] ?? '')
				};
				if (request.url === '/redirect') {
					response.writeHead(302, { Location: 'https://evil.example/steal' });
					response.end('redirecting');
					return;
				}
				if (request.url === '/slow') {
					const timer = setTimeout(() => {
						response.writeHead(200, { 'content-type': 'text/plain' });
						response.end('late');
					}, 1000);
					timer.unref();
					return;
				}
				if (request.url === '/large') {
					response.writeHead(200, { 'content-type': 'text/plain' });
					response.end('A'.repeat(2048));
					return;
				}
				response.writeHead(200, { 'content-type': 'application/json' });
				response.end(JSON.stringify(snapshot));
			});
		});
		ipv4Port = await startServer(ipv4Server);

		ipv6Server = http.createServer((request, response) => {
			response.writeHead(200, { 'content-type': 'application/json' });
			response.end(
				JSON.stringify({
					method: request.method ?? '',
					url: request.url ?? '',
					host: request.headers.host ?? ''
				})
			);
		});
		ipv6Port = await new Promise<number>((resolve, reject) => {
			ipv6Server.once('error', reject);
			ipv6Server.listen(0, '::1', () => {
				ipv6Server.off('error', reject);
				resolve((ipv6Server.address() as AddressInfo).port);
			});
		});

		const cert = await readFile(CERT_PATH);
		const key = await readFile(KEY_PATH);
		httpsServer = https.createServer({ cert, key }, (request, response) => {
			response.writeHead(200, { 'content-type': 'application/json' });
			response.end(
				JSON.stringify({
					method: request.method ?? '',
					url: request.url ?? '',
					host: request.headers.host ?? '',
					servername:
						(request.socket as { servername?: string | false }).servername ?? null
				})
			);
		});
		httpsPort = await startServer(httpsServer);
	});

	afterAll(async () => {
		await Promise.all([
			closeServer(ipv4Server),
			closeServer(ipv6Server),
			closeServer(httpsServer)
		]);
	});

	it('createPinnedLookup honors single vs all callback contracts', async () => {
		const invoke = (
			lookup: ReturnType<typeof createPinnedLookup>,
			options: unknown
		) =>
			new Promise<{
				error: Error | null;
				address: string | Array<{ address: string; family: number }>;
				family?: number;
			}>((resolve) => {
				lookup('example.test', options, (error, address, family) => {
					resolve({ error, address, family });
				});
			});

		const lookup = createPinnedLookup([' 127.0.0.1 ', '::1', 'not-an-ip']);
		const single = await invoke(lookup, {});
		expect(single.error).toBeNull();
		expect(single.address).toBe('127.0.0.1');
		expect(single.family).toBe(4);

		const numericFamily = await invoke(lookup, 4);
		expect(numericFamily.address).toBe('127.0.0.1');
		expect(numericFamily.family).toBe(4);

		const all = await invoke(lookup, { all: true });
		expect(all.error).toBeNull();
		expect(all.address).toEqual([
			{ address: '127.0.0.1', family: 4 },
			{ address: '::1', family: 6 }
		]);

		const empty = await invoke(createPinnedLookup(['invalid']), {});
		expect(empty.error).toBeInstanceOf(Error);
		expect(empty.error?.message).toMatch(/no pinned addresses/i);
	});

	it('sends IPv4 requests with method, body, and original Host header', async () => {
		const result = await performPinnedHttpRequest(
			new URL(`http://127.0.0.1:${ipv4Port}/hello?x=1`),
			['127.0.0.1'],
			{
				method: 'POST',
				headers: { 'content-type': 'text/plain', 'x-custom': 'yes' },
				body: 'payload-body',
				timeoutMs: 2000,
				maxBytes: 1024
			}
		);
		expect(result.status).toBe(200);
		expect(result.truncated).toBe(false);
		const snapshot = JSON.parse(result.body) as RequestSnapshot;
		expect(snapshot.method).toBe('POST');
		expect(snapshot.url).toBe('/hello?x=1');
		expect(snapshot.host).toBe(`127.0.0.1:${ipv4Port}`);
		expect(snapshot.body).toBe('payload-body');
		expect(snapshot.header).toBe('yes');
	});

	it('pins IPv6 connections while preserving the requested hostname Host header', async () => {
		const result = await performPinnedHttpRequest(
			new URL(`http://example.test:${ipv6Port}/ipv6`),
			['::1'],
			{
				method: 'GET',
				headers: {},
				body: '',
				timeoutMs: 2000,
				maxBytes: 1024
			}
		);
		expect(result.status).toBe(200);
		expect(JSON.parse(result.body)).toMatchObject({
			method: 'GET',
			url: '/ipv6',
			host: `example.test:${ipv6Port}`
		});
	});

	it('falls back across multiple pinned addresses', async () => {
		const result = await performPinnedHttpRequest(
			new URL(`http://multi.test:${ipv4Port}/multi`),
			['127.0.0.2', '127.0.0.1'],
			{
				method: 'GET',
				headers: {},
				body: '',
				timeoutMs: 3000,
				maxBytes: 1024
			}
		);
		expect(result.status).toBe(200);
		expect(JSON.parse(result.body)).toMatchObject({
			url: '/multi',
			host: `multi.test:${ipv4Port}`
		});
	});

	it('rejects 3xx responses instead of following redirects', async () => {
		await expect(
			performPinnedHttpRequest(new URL(`http://127.0.0.1:${ipv4Port}/redirect`), ['127.0.0.1'], {
				method: 'GET',
				headers: {},
				body: '',
				timeoutMs: 2000,
				maxBytes: 1024
			})
		).rejects.toThrow(/blocked redirect/i);
	});

	it('enforces request timeouts', async () => {
		await expect(
			performPinnedHttpRequest(new URL(`http://127.0.0.1:${ipv4Port}/slow`), ['127.0.0.1'], {
				method: 'GET',
				headers: {},
				body: '',
				timeoutMs: 100,
				maxBytes: 1024
			})
		).rejects.toThrow(/timed out/i);
	});

	it('truncates responses at maxBytes', async () => {
		const result = await performPinnedHttpRequest(
			new URL(`http://127.0.0.1:${ipv4Port}/large`),
			['127.0.0.1'],
			{
				method: 'GET',
				headers: {},
				body: '',
				timeoutMs: 2000,
				maxBytes: 64
			}
		);
		expect(result.status).toBe(200);
		expect(result.truncated).toBe(true);
		expect(result.body).toBe('A'.repeat(64));
	});

	it('performs HTTPS with SNI and rejects self-signed certificates by default', async () => {
		const result = await performPinnedHttpRequest(
			new URL(`https://example.test:${httpsPort}/tls`),
			['127.0.0.1'],
			{
				method: 'GET',
				headers: {},
				body: '',
				timeoutMs: 3000,
				maxBytes: 1024,
				rejectUnauthorized: false
			}
		);
		expect(result.status).toBe(200);
		expect(JSON.parse(result.body)).toMatchObject({
			method: 'GET',
			url: '/tls',
			host: `example.test:${httpsPort}`,
			servername: 'example.test'
		});

		await expect(
			performPinnedHttpRequest(new URL(`https://example.test:${httpsPort}/tls`), ['127.0.0.1'], {
				method: 'GET',
				headers: {},
				body: '',
				timeoutMs: 3000,
				maxBytes: 1024
			})
		).rejects.toThrow(/try-it-out request failed/i);
	});
});
