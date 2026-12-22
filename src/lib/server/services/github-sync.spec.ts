import { createHmac } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RbacRole } from '../../domain/rbac/rbac.types.js';
import { hasPermission } from '../../domain/rbac/rbac.policy.js';
import { SYSTEM_ROLE_SEEDS } from '../../domain/rbac/rbac.policy.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { getPool } from '../db/client.js';
import { importWorkspaceDocsManifest } from './docs-manifest.service.js';
import { updateWorkspaceDocsManifest } from '../repositories/workspace.repo.js';
import {
	getGitHubSyncState,
	resetGitHubSyncState
} from '../repositories/github-sync.repo.js';
import { reviewEditProposal, getPendingProposalCount, listWorkspaceProposals } from './approval.service.js';
import {
	findPageByPath,
	insertPage,
	updatePageRecord,
	deletePageById
} from '../repositories/page.repo.js';
import { getNextVersionNumber } from '../repositories/version.repo.js';
import { findWorkspaceDocsManifestBySlug } from '../repositories/workspace.repo.js';
import { resetRouteRateLimitsForTests } from '../security/route-limits.js';
import { getServerConfig } from '../config/env.js';
import { processGitHubEvent, verifyGitHubWebhookSignature } from './github-sync.service.js';
import { POST as githubWebhookPost } from '../../../routes/_api/webhooks/github/+server.js';

loadTestEnv();

const SECRET = 'phase6a-test-webhook-secret';
const API_BASE = 'https://github.test';
const REPO = 'acme/docs';
const FORK_REPO = 'fork/docs';
const NOW = new Date().toISOString();

const VALID_OPENAPI_YAML = `openapi: 3.0.3
info:
  title: Synced Pets API
  version: 1.0.0
paths:
  /pets:
    get:
      summary: List pets
      responses:
        '200':
          description: OK
`;

const VALID_MANIFEST = JSON.stringify({
	name: 'Synced Docs Site',
	navigation: {
		groups: [{ group: 'Guides', pages: ['guide', 'api/reference'] }]
	}
});

const GUIDE_MD = `---
title: Synced Guide
description: Synced from GitHub
tags:
  - synced
visibility: public
---
# Synced Guide

Read the [API](api/reference.md) and the [Start](guides/start.mdx).
`;

const UPDATED_GUIDE_MD = `---
title: Synced Guide
description: Synced from GitHub
tags:
  - synced
visibility: public
---
# Synced Guide

Read the [API](api/reference.md) and the [Start](guides/start.mdx).

Updated body from GitHub push.
`;

const API_REFERENCE_MD = `---
title: API Reference
description: Synced API reference
---
# API Reference

Back to the [Guide](../guide.md).
`;

const START_MDX = `---
title: Start
description: Getting started guide
---
# Start

<Callout type="info">Safe MDX Callout</Callout>
`;

const PR_OPENAPI_YAML = `openapi: 3.0.3
info:
  title: Pets API
  version: 1.0.0
paths:
  /pets:
    get:
      summary: List pets
      responses:
        '200':
          description: OK
`;

const PR_DOC_MD = `---
title: API Reference
description: API reference docs
---
# API Reference

Pets endpoints.
`;

interface MockConfig {
	contents: Record<string, string>;
	prFiles?: Record<string, Array<{ filename: string; status?: string }>>;
	compare?: { status?: string; httpStatus?: number; raw?: string; aheadBy?: number; behindBy?: number };
}

interface RecordedRequest {
	url: string;
	authorization: string | null;
}

function makeMockFetch(config: MockConfig) {
	const requests: RecordedRequest[] = [];
	const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url =
			typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
		const headers = new Headers(init?.headers);
		requests.push({ url, authorization: headers.get('authorization') });
		const parsed = new URL(url);
		const contentsMatch = /^\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/.exec(parsed.pathname);
		if (contentsMatch) {
			const repo = contentsMatch[1]!;
			const filePath = decodeURIComponent(contentsMatch[2]!);
			const content = config.contents[`${repo}:${filePath}`];
			if (content === undefined) {
				return new Response(JSON.stringify({ message: 'Not Found' }), {
					status: 404,
					headers: { 'content-type': 'application/json' }
				});
			}
			return new Response(
				JSON.stringify({
					type: 'file',
					encoding: 'base64',
					content: Buffer.from(content, 'utf8').toString('base64')
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		}
		const compareMatch = /^\/repos\/([^/]+\/[^/]+)\/compare\/(.+)\.\.\.(.+)$/.exec(parsed.pathname);
		if (compareMatch) {
			if (!config.compare) {
				return new Response(JSON.stringify({ message: 'Unexpected compare URL' }), {
					status: 500,
					headers: { 'content-type': 'application/json' }
				});
			}
			if (config.compare.httpStatus && config.compare.httpStatus >= 400) {
				return new Response(JSON.stringify({ message: 'compare failure' }), {
					status: config.compare.httpStatus,
					headers: { 'content-type': 'application/json' }
				});
			}
			if (config.compare.raw !== undefined) {
				return new Response(config.compare.raw, {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			return new Response(
				JSON.stringify({
					status: config.compare.status ?? 'ahead',
					ahead_by: config.compare.aheadBy ?? 1,
					behind_by: config.compare.behindBy ?? 0
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		}
		const prFilesMatch = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/files$/.exec(parsed.pathname);
		if (prFilesMatch) {
			const key = `${prFilesMatch[1]}#${prFilesMatch[2]}`;
			const files = config.prFiles?.[key];
			if (!files) {
				return new Response(JSON.stringify({ message: 'Not Found' }), {
					status: 404,
					headers: { 'content-type': 'application/json' }
				});
			}
			return new Response(JSON.stringify(files), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}
		return new Response(JSON.stringify({ message: 'Unexpected URL' }), {
			status: 500,
			headers: { 'content-type': 'application/json' }
		});
	}) as unknown as typeof fetch;
	return { fetchImpl, requests };
}

function signPayload(rawBody: string, secret = SECRET): string {
	return `sha256=${createHmac('sha256', secret).update(Buffer.from(rawBody, 'utf8')).digest('hex')}`;
}

async function invokeWebhook(options: {
	rawBody: string;
	event?: string;
	signature?: string | null;
	headers?: Record<string, string>;
}): Promise<Response> {
	const headers = new Headers(options.headers);
	if (options.event !== undefined) headers.set('x-github-event', options.event);
	const signature = options.signature === undefined ? signPayload(options.rawBody) : options.signature;
	if (signature) headers.set('x-hub-signature-256', signature);
	const request = new Request('http://localhost/_api/webhooks/github', {
		method: 'POST',
		headers,
		body: options.rawBody
	});
	const handler = githubWebhookPost as unknown as (event: { request: Request }) => Promise<Response>;
	return handler({ request });
}

function pushPayload(
	repo: string,
	ref: string,
	sha: string,
	changes: { added?: string[]; modified?: string[]; removed?: string[] },
	options: { before?: string; timestamp?: string; forced?: boolean } = {}
): Record<string, unknown> {
	return {
		repository: { full_name: repo },
		ref,
		before: options.before ?? '',
		after: sha,
		...(options.forced !== undefined ? { forced: options.forced } : {}),
		commits: [
			{
				added: changes.added ?? [],
				modified: changes.modified ?? [],
				removed: changes.removed ?? [],
				...(options.timestamp ? { timestamp: options.timestamp } : {})
			}
		]
	};
}

function pullRequestPayload(options: {
	number: number;
	title: string;
	headSha: string;
	headRepo?: string;
	baseRepo?: string;
	baseRef?: string;
}): Record<string, unknown> {
	const baseRepo = options.baseRepo ?? REPO;
	const headRepo = options.headRepo ?? baseRepo;
	return {
		action: 'opened',
		repository: { full_name: baseRepo },
		pull_request: {
			number: options.number,
			title: options.title,
			head: {
				sha: options.headSha,
				ref: `feature/pr-${options.number}`,
				repo: { full_name: headRepo }
			},
			base: {
				ref: options.baseRef ?? 'main',
				repo: { full_name: baseRepo }
			}
		}
	};
}

const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = [
	'GITHUB_WEBHOOK_SECRET',
	'GITHUB_SYNC_TOKEN',
	'GITHUB_API_URL',
	'GITHUB_SYNC_REPOS_JSON',
	'GITHUB_SYNC_WORKSPACE_SLUG'
] as const;

function applySyncEnv(): void {
	process.env.GITHUB_WEBHOOK_SECRET = SECRET;
	process.env.GITHUB_SYNC_TOKEN = 'ghp_test_token';
	process.env.GITHUB_API_URL = API_BASE;
	process.env.GITHUB_SYNC_WORKSPACE_SLUG = 'default';
	process.env.GITHUB_SYNC_REPOS_JSON = JSON.stringify({
		[REPO]: { workspaceSlug: 'default', branches: ['main'], docsRoot: 'docs' },
		[FORK_REPO]: { workspaceSlug: 'default', branches: ['main'], docsRoot: 'docs' },
		'acme/bad-ws': { workspaceSlug: 'missing-workspace', docsRoot: 'docs' }
	});
}

async function pageVersionCount(pageId: string): Promise<number> {
	return Math.max(0, (await getNextVersionNumber(pageId, 'default')) - 1);
}

const FRESHNESS_BASE_CONTENTS: Record<string, string> = {
	[`${REPO}:docs/docs.json`]: VALID_MANIFEST,
	[`${REPO}:docs/guide.md`]: GUIDE_MD,
	[`${REPO}:docs/api/reference.md`]: API_REFERENCE_MD,
	[`${REPO}:docs/guides/start.mdx`]: START_MDX
};

async function primeFreshnessBase(): Promise<void> {
	const mock = makeMockFetch({ contents: FRESHNESS_BASE_CONTENTS });
	const result = await processGitHubEvent(
		'push',
		pushPayload(
			REPO,
			'refs/heads/main',
			'fb-sha-1',
			{
				added: [
					'docs/docs.json',
					'docs/guide.md',
					'docs/api/reference.md',
					'docs/guides/start.mdx'
				]
			},
			{ before: 'fb-base', timestamp: '2026-02-01T00:00:00Z' }
		),
		{ fetchImpl: mock.fetchImpl, deliveryId: 'fb-prime-delivery' }
	);
	expect(result.status).toBe('processed');
	expect(result.ok).toBe(true);
}

describe.skipIf(!hasTestDatabaseUrl())('GitHub webhook docs sync and Autopilot PR flow', () => {
	beforeAll(() => {
		for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
		applySyncEnv();
	});

	beforeEach(async () => {
		applySyncEnv();
		resetRouteRateLimitsForTests();
		await resetTestDatabase();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		for (const key of ENV_KEYS) {
			if (savedEnv[key] === undefined) delete process.env[key];
			else process.env[key] = savedEnv[key];
		}
		await closeTestDatabase();
	});

	it('verifies webhook HMAC signatures, fails closed without secret, and handles ping/unknown/size/invalid JSON', async () => {
		const body = JSON.stringify({ zen: 'Keep it logically awesome.' });
		expect(verifyGitHubWebhookSignature(body, signPayload(body), SECRET)).toBe(true);
		expect(verifyGitHubWebhookSignature(body, signPayload(body, 'wrong'), SECRET)).toBe(false);
		expect(verifyGitHubWebhookSignature(body, 'sha256=nothex', SECRET)).toBe(false);
		expect(verifyGitHubWebhookSignature(body, null, SECRET)).toBe(false);

		delete process.env.GITHUB_WEBHOOK_SECRET;
		const noSecret = await invokeWebhook({
			rawBody: body,
			event: 'ping',
			signature: signPayload(body)
		});
		expect(noSecret.status).toBe(503);
		expect(await noSecret.json()).toMatchObject({ error: expect.stringContaining('secret') });

		process.env.GITHUB_WEBHOOK_SECRET = SECRET;
		const badSignature = await invokeWebhook({
			rawBody: body,
			event: 'ping',
			signature: signPayload(body, 'wrong-secret')
		});
		expect(badSignature.status).toBe(401);
		const missingSignature = await invokeWebhook({
			rawBody: body,
			event: 'ping',
			signature: null
		});
		expect(missingSignature.status).toBe(401);

		const ping = await invokeWebhook({ rawBody: body, event: 'ping' });
		expect(ping.status).toBe(200);
		expect(ping.headers.get('cache-control')).toBe('no-store');
		expect(await ping.json()).toMatchObject({ event: 'ping', status: 'pong' });

		const pingWithDelivery = await invokeWebhook({
			rawBody: body,
			event: 'ping',
			headers: { 'x-github-delivery': 'route-ping-delivery-1' }
		});
		expect(pingWithDelivery.status).toBe(200);
		expect(await pingWithDelivery.json()).toMatchObject({
			event: 'ping',
			status: 'pong',
			deliveryId: 'route-ping-delivery-1'
		});
		const duplicateDelivery = await invokeWebhook({
			rawBody: body,
			event: 'ping',
			headers: { 'x-github-delivery': 'route-ping-delivery-1' }
		});
		expect(duplicateDelivery.status).toBe(202);
		expect(await duplicateDelivery.json()).toMatchObject({
			status: 'ignored',
			ignoredReason: expect.stringContaining('Duplicate webhook delivery')
		});

		process.env.GITHUB_API_URL = 'http://insecure.example';
		expect(getServerConfig().githubApiUrl).toBe('https://api.github.com');
		process.env.GITHUB_API_URL = 'http://127.0.0.1:9999';
		expect(getServerConfig().githubApiUrl).toBe('http://127.0.0.1:9999');
		process.env.GITHUB_API_URL = API_BASE;

		const unsupported = await invokeWebhook({ rawBody: '{}', event: 'issues' });
		expect(unsupported.status).toBe(202);
		expect(await unsupported.json()).toMatchObject({
			event: 'issues',
			status: 'ignored'
		});

		const missingEvent = await invokeWebhook({ rawBody: '{}' });
		expect(missingEvent.status).toBe(202);
		expect(await missingEvent.json()).toMatchObject({ status: 'ignored' });

		const invalidJson = await invokeWebhook({ rawBody: '{broken', event: 'push' });
		expect(invalidJson.status).toBe(400);
		expect(await invalidJson.json()).toMatchObject({ error: 'Invalid JSON payload' });

		const tooLarge = await invokeWebhook({
			rawBody: body,
			event: 'push',
			signature: signPayload(body),
			headers: { 'content-length': String(1_000_001) }
		});
		expect(tooLarge.status).toBe(413);
	});

	it('rate limits webhook requests before HMAC verification', async () => {
		resetRouteRateLimitsForTests();
		for (let index = 0; index < 120; index += 1) {
			const response = await invokeWebhook({ rawBody: '{}', event: 'ping' });
			expect(response.status).toBe(200);
		}
		const limited = await invokeWebhook({ rawBody: '{}', event: 'ping' });
		expect(limited.status).toBe(429);
		expect(limited.headers.get('retry-after')).toBeTruthy();
	});

	it('syncs valid manifest, markdown, MDX, and OpenAPI through the webhook route and only within docsRoot', async () => {
		const mock = makeMockFetch({
			contents: {
				[`${REPO}:docs/docs.json`]: VALID_MANIFEST,
				[`${REPO}:docs/guide.md`]: GUIDE_MD,
				[`${REPO}:docs/api/reference.md`]: API_REFERENCE_MD,
				[`${REPO}:docs/guides/start.mdx`]: START_MDX,
				[`${REPO}:docs/openapi.yaml`]: VALID_OPENAPI_YAML
			}
		});
		vi.stubGlobal('fetch', mock.fetchImpl);
		const payload = pushPayload(REPO, 'refs/heads/main', 'push-sha-1', {
			added: [
				'docs/docs.json',
				'docs/guide.md',
				'docs/api/reference.md',
				'docs/guides/start.mdx',
				'docs/openapi.yaml',
				'README.md',
				'src/docs/outside.md'
			]
		});
		const rawBody = JSON.stringify(payload);
		const response = await invokeWebhook({ rawBody, event: 'push' });
		expect(response.status).toBe(200);
		const report = (await response.json()) as Record<string, any>;
		expect(report).toMatchObject({
			event: 'push',
			status: 'processed',
			ok: true,
			workspace: 'default',
			repo: REPO,
			branch: 'main',
			sha: 'push-sha-1'
		});
		expect(report.pages.created).toEqual(['api/reference', 'guide', 'guides/start']);
		expect(report.files.ignored).toEqual(['README.md', 'src/docs/outside.md']);
		expect(report.manifest).toMatchObject({
			path: 'docs/docs.json',
			updated: true,
			errors: []
		});
		expect(report.validation.ok).toBe(true);

		const guide = await findPageByPath('guide', 'default');
		expect(guide).not.toBeNull();
		expect(guide).toMatchObject({
			title: 'Synced Guide',
			description: 'Synced from GitHub',
			visibility: 'public',
			publishState: 'published',
			tags: ['synced']
		});
		expect(guide?.content).toContain('Read the [API](api/reference.md)');
		expect(guide?.content).not.toContain('title: Synced Guide');
		expect(guide?.frontmatter.visibility).toBe('public');
		expect(await pageVersionCount(guide!.id)).toBe(1);

		const apiPage = await findPageByPath('api/reference', 'default');
		expect(apiPage?.title).toBe('API Reference');
		expect(apiPage?.visibility).toBe('workspace');

		const mdxPage = await findPageByPath('guides/start', 'default');
		expect(mdxPage?.content).toContain('<Callout type="info">Safe MDX Callout</Callout>');

		const manifestRow = await findWorkspaceDocsManifestBySlug('default');
		expect(manifestRow?.docsManifest).toMatchObject({ name: 'Synced Docs Site' });

		const contentRequests = mock.requests.filter((item) => item.url.includes('/contents/'));
		expect(contentRequests).toHaveLength(5);
		expect(contentRequests.every((item) => item.url.includes('ref=push-sha-1'))).toBe(true);
		expect(contentRequests.every((item) => item.authorization === 'Bearer ghp_test_token')).toBe(true);
		expect(
			contentRequests.some(
				(item) =>
					item.url.endsWith('/docs/guide.md?ref=push-sha-1') ||
					item.url.includes('/contents/docs/guide.md?ref=push-sha-1')
			)
		).toBe(true);
		expect(
			contentRequests.some(
				(item) => item.url.includes('README.md') || item.url.includes('outside.md')
			)
		).toBe(false);
	});

	it('is idempotent for unchanged pushes, versions updates, and unpublishes removed docs without hard delete', async () => {
		const contents: Record<string, string> = {
			[`${REPO}:docs/docs.json`]: VALID_MANIFEST,
			[`${REPO}:docs/guide.md`]: GUIDE_MD,
			[`${REPO}:docs/api/reference.md`]: API_REFERENCE_MD,
			[`${REPO}:docs/guides/start.mdx`]: START_MDX
		};
		const firstMock = makeMockFetch({ contents });
		const firstPush = pushPayload(REPO, 'refs/heads/main', 'push-sha-1', {
			added: ['docs/docs.json', 'docs/guide.md', 'docs/api/reference.md', 'docs/guides/start.mdx']
		});
		const first = await processGitHubEvent('push', firstPush, { fetchImpl: firstMock.fetchImpl });
		expect(first.ok).toBe(true);
		expect(first.pages.created).toEqual(['api/reference', 'guide', 'guides/start']);

		const repeatMock = makeMockFetch({ contents });
		const repeat = await processGitHubEvent('push', firstPush, { fetchImpl: repeatMock.fetchImpl });
		expect(repeat.status).toBe('ignored');
		expect(repeat.stale).toBe(true);
		expect(repeat.duplicate).toBe(true);
		expect(repeat.pages.created).toEqual([]);
		expect(repeatMock.requests).toEqual([]);
		const guideAfterRepeat = await findPageByPath('guide', 'default');
		expect(await pageVersionCount(guideAfterRepeat!.id)).toBe(1);

		const updatedMock = makeMockFetch({
			contents: {
				...contents,
				[`${REPO}:docs/guide.md`]: UPDATED_GUIDE_MD
			}
		});
		const updated = await processGitHubEvent(
			'push',
			pushPayload(
				REPO,
				'refs/heads/main',
				'push-sha-2',
				{ modified: ['docs/guide.md'] },
				{ before: 'push-sha-1' }
			),
			{ fetchImpl: updatedMock.fetchImpl }
		);
		expect(updated.ok).toBe(true);
		expect(updated.pages.updated).toEqual(['guide']);
		expect(updated.pages.created).toEqual([]);
		expect(updated.manifest).toBeNull();
		const guideAfterUpdate = await findPageByPath('guide', 'default');
		expect(guideAfterUpdate?.content).toContain('Updated body from GitHub push.');
		expect(guideAfterUpdate?.title).toBe('Synced Guide');
		expect(await pageVersionCount(guideAfterUpdate!.id)).toBe(2);

		const removedMock = makeMockFetch({ contents: {} });
		const removePush = pushPayload(
			REPO,
			'refs/heads/main',
			'push-sha-3',
			{ removed: ['docs/guide.md', 'docs/api/reference.md'] },
			{ before: 'push-sha-2' }
		);
		const removed = await processGitHubEvent('push', removePush, {
			fetchImpl: removedMock.fetchImpl
		});
		expect(removed.ok).toBe(true);
		expect(removed.pages.deleted).toEqual(['api/reference', 'guide']);
		expect(removedMock.requests).toEqual([]);
		const guideAfterRemove = await findPageByPath('guide', 'default');
		expect(guideAfterRemove).not.toBeNull();
		expect(guideAfterRemove?.publishState).toBe('draft');
		expect(await pageVersionCount(guideAfterRemove!.id)).toBe(3);
		const apiAfterRemove = await findPageByPath('api/reference', 'default');
		expect(apiAfterRemove?.publishState).toBe('draft');
		expect(await pageVersionCount(apiAfterRemove!.id)).toBe(2);

		const repeatRemove = await processGitHubEvent('push', removePush, {
			fetchImpl: removedMock.fetchImpl
		});
		expect(repeatRemove.status).toBe('ignored');
		expect(repeatRemove.duplicate).toBe(true);
		expect(repeatRemove.pages.deleted).toEqual([]);
		expect(await pageVersionCount(guideAfterRemove!.id)).toBe(3);
	});

	it('deduplicates deliveries and rejects stale/out-of-order push replays before mutating pages or manifests', async () => {
		const NEW_MANIFEST = JSON.stringify({
			name: 'Newer Docs Site',
			navigation: { groups: [{ group: 'Guides', pages: ['guide'] }] }
		});
		const NEW_GUIDE = `---
title: Newer Guide
description: Newer description
---
# Newer Guide

NEWER_GUIDE_BODY
`;
		const THIRD_GUIDE = `---
title: Third Guide
description: Third description
---
# Third Guide

THIRD_GUIDE_BODY
`;
		const contentsA: Record<string, string> = {
			[`${REPO}:docs/docs.json`]: VALID_MANIFEST,
			[`${REPO}:docs/guide.md`]: GUIDE_MD,
			[`${REPO}:docs/api/reference.md`]: API_REFERENCE_MD,
			[`${REPO}:docs/guides/start.mdx`]: START_MDX
		};
		const mockA = makeMockFetch({ contents: contentsA });
		const pushA = pushPayload(
			REPO,
			'refs/heads/main',
			'sync-sha-a',
			{ added: ['docs/docs.json', 'docs/guide.md', 'docs/api/reference.md', 'docs/guides/start.mdx'] },
			{ before: 'sync-sha-base', timestamp: '2026-01-01T00:00:00Z' }
		);
		const first = await processGitHubEvent('push', pushA, {
			fetchImpl: mockA.fetchImpl,
			deliveryId: 'delivery-a'
		});
		expect(first.status).toBe('processed');
		expect(first.ok).toBe(true);
		expect(first.deliveryId).toBe('delivery-a');
		expect(first.pages.created).toEqual(['api/reference', 'guide', 'guides/start']);

		const duplicateMock = makeMockFetch({ contents: contentsA });
		const duplicate = await processGitHubEvent('push', pushA, {
			fetchImpl: duplicateMock.fetchImpl,
			deliveryId: 'delivery-a'
		});
		expect(duplicate.status).toBe('ignored');
		expect(duplicate.ignoredReason).toContain('Duplicate webhook delivery');
		expect(duplicateMock.requests).toEqual([]);

		const guideAfterA = await findPageByPath('guide', 'default');
		expect(guideAfterA).not.toBeNull();
		const versionsAfterA = await pageVersionCount(guideAfterA!.id);

		const contentsB: Record<string, string> = {
			[`${REPO}:docs/docs.json`]: NEW_MANIFEST,
			[`${REPO}:docs/guide.md`]: NEW_GUIDE
		};
		const mockB = makeMockFetch({ contents: contentsB });
		const pushB = pushPayload(
			REPO,
			'refs/heads/main',
			'sync-sha-b',
			{ modified: ['docs/docs.json', 'docs/guide.md'], removed: ['docs/api/reference.md'] },
			{ before: 'sync-sha-a', timestamp: '2026-01-02T00:00:00Z' }
		);
		const second = await processGitHubEvent('push', pushB, {
			fetchImpl: mockB.fetchImpl,
			deliveryId: 'delivery-b'
		});
		expect(second.ok).toBe(true);
		expect(second.pages.updated).toContain('guide');
		expect(second.pages.deleted).toEqual(['api/reference']);
		const guideAfterB = await findPageByPath('guide', 'default');
		expect(guideAfterB?.content).toContain('NEWER_GUIDE_BODY');
		expect(guideAfterB?.title).toBe('Newer Guide');
		const versionsAfterB = await pageVersionCount(guideAfterB!.id);
		expect(versionsAfterB).toBe(versionsAfterA + 1);
		const manifestAfterB = (await findWorkspaceDocsManifestBySlug('default'))?.docsManifest;
		expect(manifestAfterB).toMatchObject({ name: 'Newer Docs Site' });
		expect((await findPageByPath('api/reference', 'default'))?.publishState).toBe('draft');

		// Replaying older push A with a fresh delivery id must not overwrite newer pages/manifest or unpublish.
		const staleMock = makeMockFetch({ contents: contentsA });
		const staleReplay = await processGitHubEvent(
			'push',
			pushPayload(
				REPO,
				'refs/heads/main',
				'sync-sha-a',
				{
					modified: ['docs/guide.md', 'docs/docs.json'],
					removed: ['docs/api/reference.md']
				},
				{ before: 'sync-sha-base', timestamp: '2026-01-01T00:00:00Z' }
			),
			{ fetchImpl: staleMock.fetchImpl, deliveryId: 'delivery-a-replay' }
		);
		expect(staleReplay.status).toBe('ignored');
		expect(staleReplay.stale).toBe(true);
		expect(staleMock.requests).toEqual([]);
		expect((await findPageByPath('guide', 'default'))?.content).toContain('NEWER_GUIDE_BODY');
		expect(await pageVersionCount(guideAfterB!.id)).toBe(versionsAfterB);
		expect((await findWorkspaceDocsManifestBySlug('default'))?.docsManifest).toEqual(manifestAfterB);
		expect((await findPageByPath('api/reference', 'default'))?.publishState).toBe('draft');

		// Out-of-order older timestamp must be ignored without fetching.
		const olderMock = makeMockFetch({ contents: contentsA, compare: { status: 'behind' } });
		const older = await processGitHubEvent(
			'push',
			pushPayload(
				REPO,
				'refs/heads/main',
				'sync-sha-old',
				{ removed: ['docs/guide.md'] },
				{ before: 'sync-sha-base', timestamp: '2025-12-31T00:00:00Z' }
			),
			{ fetchImpl: olderMock.fetchImpl, deliveryId: 'delivery-old' }
		);
		expect(older.status).toBe('ignored');
		expect(older.stale).toBe(true);
		expect(olderMock.requests.some((item) => item.url.includes('/compare/'))).toBe(true);
		expect(olderMock.requests.some((item) => item.url.includes('/contents/'))).toBe(false);
		expect((await findPageByPath('guide', 'default'))?.publishState).toBe('published');

		// Normal newer push still syncs.
		const contentsC: Record<string, string> = {
			[`${REPO}:docs/docs.json`]: NEW_MANIFEST,
			[`${REPO}:docs/guide.md`]: THIRD_GUIDE
		};
		const mockC = makeMockFetch({ contents: contentsC });
		const third = await processGitHubEvent(
			'push',
			pushPayload(
				REPO,
				'refs/heads/main',
				'sync-sha-c',
				{ modified: ['docs/guide.md'] },
				{ before: 'sync-sha-b', timestamp: '2026-01-03T00:00:00Z' }
			),
			{ fetchImpl: mockC.fetchImpl, deliveryId: 'delivery-c' }
		);
		expect(third.ok).toBe(true);
		expect(third.pages.updated).toContain('guide');
		expect((await findPageByPath('guide', 'default'))?.content).toContain('THIRD_GUIDE_BODY');
		expect(await pageVersionCount(guideAfterB!.id)).toBe(versionsAfterB + 1);

		const staleBMock = makeMockFetch({ contents: contentsB });
		const staleB = await processGitHubEvent('push', pushB, {
			fetchImpl: staleBMock.fetchImpl,
			deliveryId: 'delivery-b-replay'
		});
		expect(staleB.status).toBe('ignored');
		expect(staleB.stale).toBe(true);
		expect(staleBMock.requests).toEqual([]);
		expect((await findPageByPath('guide', 'default'))?.content).toContain('THIRD_GUIDE_BODY');
		expect((await findWorkspaceDocsManifestBySlug('default'))?.docsManifest).toEqual(manifestAfterB);
	});

	it('never persists an invalid manifest, skips invalid frontmatter, rejects unsafe paths, ignores unmapped repos/branches, and rejects missing workspaces', async () => {
		const validManifestMock = makeMockFetch({
			contents: {
				[`${REPO}:docs/docs.json`]: VALID_MANIFEST,
				[`${REPO}:docs/guide.md`]: GUIDE_MD,
				[`${REPO}:docs/api/reference.md`]: API_REFERENCE_MD,
				[`${REPO}:docs/guides/start.mdx`]: START_MDX
			}
		});
		const importManifest = await processGitHubEvent(
			'push',
			pushPayload(REPO, 'refs/heads/main', 'push-manifest-1', {
				added: [
					'docs/docs.json',
					'docs/guide.md',
					'docs/api/reference.md',
					'docs/guides/start.mdx'
				]
			}),
			{ fetchImpl: validManifestMock.fetchImpl }
		);
		expect(importManifest.status).toBe('processed');
		expect(importManifest.ok).toBe(true);
		expect(importManifest.validation?.ok).toBe(true);
		const originalManifest = (await findWorkspaceDocsManifestBySlug('default'))?.docsManifest;
		expect(originalManifest).toMatchObject({ name: 'Synced Docs Site' });

		const invalidManifestJson = JSON.stringify({
			branding: { colors: { primary: 'not-a-color' } }
		});
		const invalidManifestMock = makeMockFetch({
			contents: {
				[`${REPO}:docs/docs.json`]: invalidManifestJson,
				[`${REPO}:docs/bad.md`]: '---\ntitle: ""\n---\n# Bad\n'
			}
		});
		const invalid = await processGitHubEvent(
			'push',
			pushPayload(
				REPO,
				'refs/heads/main',
				'push-manifest-2',
				{
					modified: ['docs/docs.json'],
					added: ['docs/bad.md']
				},
				{ before: 'push-manifest-1' }
			),
			{ fetchImpl: invalidManifestMock.fetchImpl }
		);
		expect(invalid.ok).toBe(false);
		expect(invalid.manifest).toMatchObject({
			path: 'docs/docs.json',
			updated: false
		});
		expect(invalid.manifest?.errors.length).toBeGreaterThan(0);
		expect(invalid.errors.some((message) => message.includes('invalid_manifest'))).toBe(true);
		expect(invalid.validation?.ok).toBe(false);
		expect(await findWorkspaceDocsManifestBySlug('default')).toMatchObject({
			docsManifest: originalManifest
		});
		expect(await findPageByPath('bad', 'default')).toBeNull();
		expect(invalid.errors.some((message) => message.includes('Skipped docs/bad.md'))).toBe(true);

		const openApiObjectManifestMock = makeMockFetch({
			contents: {
				[`${REPO}:docs/docs.json`]: JSON.stringify({
					name: 'Invalid Object OpenAPI',
					openapi: {
						content: { openapi: '2.0', info: { title: 'Legacy', version: '1' }, paths: {} }
					}
				})
			}
		});
		const openApiObjectManifest = await processGitHubEvent(
			'push',
			pushPayload(
				REPO,
				'refs/heads/main',
				'push-manifest-openapi',
				{ modified: ['docs/docs.json'] },
				{ before: 'push-manifest-2' }
			),
			{ fetchImpl: openApiObjectManifestMock.fetchImpl }
		);
		expect(openApiObjectManifest.ok).toBe(false);
		expect(openApiObjectManifest.manifest).toMatchObject({
			path: 'docs/docs.json',
			updated: false
		});
		expect(openApiObjectManifest.manifest?.errors.length).toBeGreaterThan(0);
		expect(
			openApiObjectManifest.validation?.issues.some((item) => item.code === 'invalid_openapi')
		).toBe(true);
		expect(await findWorkspaceDocsManifestBySlug('default')).toMatchObject({
			docsManifest: originalManifest
		});

		const unsafeMock = makeMockFetch({ contents: {} });
		const unsafe = await processGitHubEvent(
			'push',
			pushPayload(
				REPO,
				'refs/heads/main',
				'push-unsafe',
				{ added: ['../escape.md', 'docs/../evil.md'] },
				{ before: 'push-manifest-openapi' }
			),
			{ fetchImpl: unsafeMock.fetchImpl }
		);
		expect(unsafe.ok).toBe(false);
		expect(unsafe.status).toBe('processed');
		expect(unsafe.errors.filter((message) => message.includes('Rejected unsafe file path')).length).toBe(2);
		expect(unsafe.pages.created).toEqual([]);
		expect(unsafeMock.requests).toEqual([]);

		const ignoredRepo = await processGitHubEvent(
			'push',
			pushPayload('acme/unmapped', 'refs/heads/main', 'push-unmapped', {
				added: ['docs/docs.json']
			}),
			{ fetchImpl: makeMockFetch({ contents: {} }).fetchImpl }
		);
		expect(ignoredRepo.status).toBe('ignored');
		expect(ignoredRepo.ok).toBe(true);
		expect(ignoredRepo.pages.created).toEqual([]);

		const ignoredBranch = await processGitHubEvent(
			'push',
			pushPayload(REPO, 'refs/heads/feature', 'push-branch', {
				added: ['docs/docs.json']
			}),
			{ fetchImpl: makeMockFetch({ contents: {} }).fetchImpl }
		);
		expect(ignoredBranch.status).toBe('ignored');
		expect(ignoredBranch.branch).toBe('feature');

		const missingWorkspace = await processGitHubEvent(
			'push',
			pushPayload('acme/bad-ws', 'refs/heads/main', 'push-bad-ws', {
				added: ['docs/docs.json']
			}),
			{ fetchImpl: makeMockFetch({ contents: {} }).fetchImpl }
		);
		expect(missingWorkspace.status).toBe('rejected');
		expect(missingWorkspace.ok).toBe(false);
		expect(missingWorkspace.errors.join(' ')).toContain('missing-workspace');
	});

	it('validates docs-only PRs without creating Autopilot proposals or mutating pages', async () => {
		const mock = makeMockFetch({
			contents: {
				[`${FORK_REPO}:docs/guide.md`]: PR_DOC_MD
			},
			prFiles: {
				[`${REPO}#11`]: [{ filename: 'docs/guide.md', status: 'modified' }]
			}
		});
		const result = await processGitHubEvent(
			'pull_request',
			pullRequestPayload({
				number: 11,
				title: 'Docs only update',
				headSha: 'pr-docs-sha',
				headRepo: FORK_REPO
			}),
			{ fetchImpl: mock.fetchImpl }
		);
		expect(result.status).toBe('processed');
		expect(result.ok).toBe(true);
		expect(result.autopilot).toMatchObject({ triggered: false });
		expect(await getPendingProposalCount('default')).toBe(0);
		expect(await listWorkspaceProposals('default', 'all')).toEqual([]);
		expect(await findPageByPath('guide', 'default')).toBeNull();
		expect(result.validation?.ok).toBe(true);
		expect(mock.requests.some((item) => item.url === `${API_BASE}/repos/${REPO}/pulls/11/files?per_page=100&page=1`)).toBe(true);
		expect(
			mock.requests.some(
				(item) =>
					item.url.includes(`/repos/${FORK_REPO}/contents/docs/guide.md`) &&
					item.url.includes('ref=pr-docs-sha')
			)
		).toBe(true);

		const unmappedFork = await processGitHubEvent(
			'pull_request',
			pullRequestPayload({
				number: 12,
				title: 'Unmapped fork',
				headSha: 'pr-fork-sha',
				headRepo: 'unmapped/fork'
			}),
			{ fetchImpl: makeMockFetch({ contents: {} }).fetchImpl }
		);
		expect(unmappedFork.status).toBe('ignored');
		expect(unmappedFork.autopilot).toBeNull();
	});

	it('creates deterministic idempotent Autopilot proposals for API/core PRs and honors reject/approve lifecycle for new pages', async () => {
		const mockConfig: MockConfig = {
			contents: {
				[`${FORK_REPO}:docs/api/reference.md`]: PR_DOC_MD,
				[`${FORK_REPO}:docs/openapi.yaml`]: PR_OPENAPI_YAML
			},
			prFiles: {
				[`${REPO}#7`]: [
					{ filename: 'src/lib/foo.ts', status: 'modified' },
					{ filename: 'docs/api/reference.md', status: 'added' },
					{ filename: 'docs/openapi.yaml', status: 'added' }
				]
			}
		};
		const mock = makeMockFetch(mockConfig);
		const payload = pullRequestPayload({
			number: 7,
			title: 'Add pets API',
			headSha: 'pr-7-sha-a',
			headRepo: FORK_REPO
		});
		const first = await processGitHubEvent('pull_request', payload, { fetchImpl: mock.fetchImpl });
		expect(first.ok).toBe(true);
		expect(first.autopilot).toMatchObject({
			triggered: true,
			created: true,
			proposalStatus: 'pending',
			targetPagePath: 'api/reference'
		});
		const proposalId = first.autopilot!.proposalId!;
		expect(proposalId).toBeTruthy();
		expect(await getPendingProposalCount('default')).toBe(1);
		const proposals = await listWorkspaceProposals('default', 'pending');
		expect(proposals).toHaveLength(1);
		expect(proposals[0]).toMatchObject({
			id: proposalId,
			pagePath: 'api/reference',
			baseVersionNumber: 0,
			status: 'pending',
			source: 'github_pr_autopilot',
			sourceKey: `github_pr:${REPO}#7:pr-7-sha-a`,
			authorName: 'GitHub Autopilot'
		});
		expect(proposals[0]!.sourceMetadata).toMatchObject({
			kind: 'github_pr_autopilot',
			repo: REPO,
			headRepo: FORK_REPO,
			prNumber: 7,
			headSha: 'pr-7-sha-a',
			title: 'Add pets API',
			targetPagePath: 'api/reference',
			changedFiles: ['docs/api/reference.md', 'docs/openapi.yaml', 'src/lib/foo.ts'],
			endpoints: ['GET /pets'],
			visibility: 'workspace'
		});
		const metadata = proposals[0]!.sourceMetadata as Record<string, any>;
		expect(metadata.suggestedDiff).toContain('Add pets API');
		expect(metadata.suggestedDiff).toContain('GET /pets');
		expect(proposals[0]!.proposedContent).toContain('## Autopilot PR suggestions');
		expect(await findPageByPath('api/reference', 'default')).toBeNull();

		const repeat = await processGitHubEvent('pull_request', payload, {
			fetchImpl: makeMockFetch(mockConfig).fetchImpl
		});
		expect(repeat.autopilot).toMatchObject({
			triggered: true,
			created: false,
			proposalId,
			proposalStatus: 'pending',
			targetPagePath: 'api/reference'
		});
		expect(await getPendingProposalCount('default')).toBe(1);
		expect(await listWorkspaceProposals('default', 'all')).toHaveLength(1);

		const roleBySlug = new Map(
			SYSTEM_ROLE_SEEDS.map((seed) => [seed.slug, seed as unknown as RbacRole])
		);
		expect(hasPermission(roleBySlug.get('viewer') ?? null, 'approvals:review')).toBe(false);
		expect(hasPermission(roleBySlug.get('reviewer') ?? null, 'approvals:review')).toBe(true);
		expect(hasPermission(roleBySlug.get('admin') ?? null, 'approvals:review')).toBe(true);

		const reviewer = { id: '', name: 'Reviewer', role: 'reviewer' };
		const rejected = await reviewEditProposal(
			{ proposalId, decision: 'reject', reviewNote: 'Not needed' },
			reviewer,
			'default'
		);
		expect(rejected.status).toBe('rejected');
		expect(await findPageByPath('api/reference', 'default')).toBeNull();
		expect(await getPendingProposalCount('default')).toBe(0);
		const repeatAfterReject = await processGitHubEvent('pull_request', payload, {
			fetchImpl: makeMockFetch(mockConfig).fetchImpl
		});
		expect(repeatAfterReject.autopilot).toMatchObject({
			triggered: true,
			created: false,
			proposalId,
			proposalStatus: 'rejected'
		});
		expect(await listWorkspaceProposals('default', 'all')).toHaveLength(1);
		expect(await findPageByPath('api/reference', 'default')).toBeNull();

		const nextSha = 'pr-7-sha-b';
		const nextPayload = pullRequestPayload({
			number: 7,
			title: 'Add pets API',
			headSha: nextSha,
			headRepo: FORK_REPO
		});
		const second = await processGitHubEvent('pull_request', nextPayload, {
			fetchImpl: makeMockFetch(mockConfig).fetchImpl
		});
		expect(second.autopilot).toMatchObject({
			triggered: true,
			created: true,
			proposalStatus: 'pending',
			targetPagePath: 'api/reference'
		});
		const secondId = second.autopilot!.proposalId!;
		expect(secondId).not.toBe(proposalId);
		const approved = await reviewEditProposal(
			{ proposalId: secondId, decision: 'approve', reviewNote: 'Looks good' },
			reviewer,
			'default'
		);
		expect(approved.status).toBe('approved');
		expect(approved.reviewerName).toBe('Reviewer');
		const createdPage = await findPageByPath('api/reference', 'default');
		expect(createdPage).not.toBeNull();
		expect(createdPage?.content).toContain('## Autopilot PR suggestions');
		expect(createdPage?.title).toBe('API Documentation Updates (PR #7)');
		expect(createdPage?.visibility).toBe('workspace');
		expect(createdPage?.publishState).toBe('draft');
		expect(await pageVersionCount(createdPage!.id)).toBe(1);
		expect(await getPendingProposalCount('default')).toBe(0);
	});

	it('targets an existing page for Autopilot proposals and only updates it on approval', async () => {
		const existing = await insertPage({
			workspaceId: 'default',
			path: 'docs/api',
			title: 'API Docs',
			description: 'Existing API docs',
			icon: '',
			content: '# API Docs\n\nOriginal content.',
			tags: ['api'],
			publishState: 'published',
			visibility: 'public',
			outboundTargets: [],
			now: NOW,
			reason: 'Seed existing target'
		});
		const mockConfig: MockConfig = {
			contents: {},
			prFiles: {
				[`${REPO}#9`]: [{ filename: 'src/lib/server/service.ts', status: 'modified' }]
			}
		};
		const payload = pullRequestPayload({
			number: 9,
			title: 'Update server service',
			headSha: 'pr-9-sha-a'
		});
		const first = await processGitHubEvent('pull_request', payload, {
			fetchImpl: makeMockFetch(mockConfig).fetchImpl
		});
		expect(first.ok).toBe(true);
		expect(first.autopilot).toMatchObject({
			triggered: true,
			created: true,
			targetPagePath: 'docs/api',
			proposalStatus: 'pending'
		});
		const proposalId = first.autopilot!.proposalId!;
		const proposal = (await listWorkspaceProposals('default', 'pending')).find(
			(item) => item.id === proposalId
		);
		expect(proposal).toMatchObject({
			pageId: existing.id,
			pagePath: 'docs/api',
			baseVersionNumber: 1,
			proposedTitle: 'API Docs',
			proposedPublishState: 'published'
		});
		const before = await findPageByPath('docs/api', 'default');
		expect(before?.content).toBe('# API Docs\n\nOriginal content.');
		expect(before?.publishState).toBe('published');
		expect(await pageVersionCount(existing.id)).toBe(1);

		const reviewer = { id: '', name: 'Reviewer', role: 'reviewer' };
		const approved = await reviewEditProposal(
			{ proposalId, decision: 'approve', reviewNote: 'Update docs' },
			reviewer,
			'default'
		);
		expect(approved.status).toBe('approved');
		const updated = await findPageByPath('docs/api', 'default');
		expect(updated?.title).toBe('API Docs');
		expect(updated?.publishState).toBe('published');
		expect(updated?.visibility).toBe('public');
		expect(updated?.content).toContain('Original content.');
		expect(updated?.content).toContain('## Autopilot PR suggestions');
		expect(updated?.content).toContain('Update server service');
		expect(await pageVersionCount(existing.id)).toBe(2);

		const rejectPayload = pullRequestPayload({
			number: 10,
			title: 'Another service change',
			headSha: 'pr-10-sha-a'
		});
		const rejectConfig: MockConfig = {
			contents: {},
			prFiles: {
				[`${REPO}#10`]: [{ filename: 'src/lib/server/other.ts', status: 'modified' }]
			}
		};
		const second = await processGitHubEvent('pull_request', rejectPayload, {
			fetchImpl: makeMockFetch(rejectConfig).fetchImpl
		});
		expect(second.autopilot).toMatchObject({ triggered: true, created: true });
		const rejected = await reviewEditProposal(
			{ proposalId: second.autopilot!.proposalId!, decision: 'reject', reviewNote: 'Skip' },
			reviewer,
			'default'
		);
		expect(rejected.status).toBe('rejected');
		const afterReject = await findPageByPath('docs/api', 'default');
		expect(afterReject?.content).toBe(updated?.content);
		expect(await pageVersionCount(existing.id)).toBe(2);
	});

	it('enforces PR action/head-repo/repo validation, early dedup, truncation flag, and removed-page link validation', async () => {
		let fetchCalls = 0;
		const noFetch = (async () => {
			fetchCalls += 1;
			return new Response('{}', { status: 500 });
		}) as unknown as typeof fetch;

		const closedPayload = pullRequestPayload({ number: 30, title: 'Closed', headSha: 'closed-sha' });
		(closedPayload as Record<string, unknown>).action = 'closed';
		const closed = await processGitHubEvent('pull_request', closedPayload, { fetchImpl: noFetch });
		expect(closed.status).toBe('ignored');
		expect(closed.ignoredReason).toContain('Unsupported pull_request action');
		expect(fetchCalls).toBe(0);

		const missingHeadPayload = pullRequestPayload({
			number: 31,
			title: 'Deleted fork',
			headSha: 'fork-sha'
		});
		const missingPullRequest = missingHeadPayload.pull_request as Record<string, unknown>;
		(missingPullRequest.head as Record<string, unknown>).repo = null;
		const missingHead = await processGitHubEvent('pull_request', missingHeadPayload, {
			fetchImpl: noFetch
		});
		expect(missingHead.status).toBe('ignored');
		expect(missingHead.ignoredReason).toContain('head repository');
		expect(fetchCalls).toBe(0);

		const missingBasePayload = pullRequestPayload({
			number: 36,
			title: 'Missing base ref',
			headSha: 'missing-base-ref-sha'
		});
		const missingBasePr = missingBasePayload.pull_request as Record<string, unknown>;
		(missingBasePr.base as Record<string, unknown>).ref = '';
		const missingBase = await processGitHubEvent('pull_request', missingBasePayload, {
			fetchImpl: noFetch
		});
		expect(missingBase.status).toBe('rejected');
		expect(missingBase.errors.join(' ')).toContain('base.ref');
		expect(fetchCalls).toBe(0);

		const missingBaseObjectPayload = pullRequestPayload({
			number: 37,
			title: 'No base object',
			headSha: 'no-base-object-sha'
		});
		const missingBaseObjectPr = missingBaseObjectPayload.pull_request as Record<string, unknown>;
		delete missingBaseObjectPr.base;
		const missingBaseObject = await processGitHubEvent(
			'pull_request',
			missingBaseObjectPayload,
			{ fetchImpl: noFetch }
		);
		expect(missingBaseObject.status).toBe('rejected');
		expect(missingBaseObject.errors.join(' ')).toContain('base.ref');
		expect(fetchCalls).toBe(0);

		const badPush = await processGitHubEvent(
			'push',
			pushPayload('../docs', 'refs/heads/main', 'bad-sha', { added: ['docs/guide.md'] }),
			{ fetchImpl: noFetch }
		);
		expect(badPush.status).toBe('rejected');
		expect(fetchCalls).toBe(0);
		const badPr = await processGitHubEvent(
			'pull_request',
			pullRequestPayload({ number: 32, title: 'Bad repo', headSha: 'bad-pr', baseRepo: '..' }),
			{ fetchImpl: noFetch }
		);
		expect(badPr.status).toBe('rejected');
		expect(fetchCalls).toBe(0);

		const oldPage = await insertPage({
			workspaceId: 'default',
			path: 'old',
			title: 'Old Page',
			description: '',
			icon: '',
			content: '# Old Page',
			tags: [],
			publishState: 'published',
			visibility: 'public',
			outboundTargets: [],
			now: NOW,
			reason: 'removed page test'
		});
		const removedMock = makeMockFetch({
			contents: {
				[`${REPO}:docs/guide.md`]: '---\ntitle: Guide\n---\n# Guide\n\n[Old page](old.md)\n'
			},
			prFiles: {
				[`${REPO}#33`]: [
					{ filename: 'docs/guide.md', status: 'added' },
					{ filename: 'docs/old.md', status: 'removed' }
				]
			}
		});
		const removedResult = await processGitHubEvent(
			'pull_request',
			pullRequestPayload({ number: 33, title: 'Remove old docs', headSha: 'removed-sha' }),
			{ fetchImpl: removedMock.fetchImpl }
		);
		expect(removedResult.status).toBe('processed');
		expect(removedResult.validation?.ok).toBe(false);
		expect(
			removedResult.errors.some(
				(error) => error.includes('dead_link') && error.includes('old.md')
			)
		).toBe(true);
		expect(removedResult.autopilot).toMatchObject({ triggered: false });
		expect(oldPage.id).toBeTruthy();

		const truncatedFetch = (async (input: RequestInfo | URL) => {
			const rawUrl =
				typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
			const parsedUrl = new URL(rawUrl);
			if (parsedUrl.pathname === `/repos/${REPO}/pulls/34/files`) {
				const page = Number.parseInt(parsedUrl.searchParams.get('page') ?? '1', 10);
				const files = Array.from({ length: 100 }, (_, index) => ({
					filename: `src/generated/page-${page}-file-${index}.ts`,
					status: 'modified'
				}));
				return new Response(JSON.stringify(files), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
		}) as unknown as typeof fetch;
		const truncated = await processGitHubEvent(
			'pull_request',
			pullRequestPayload({ number: 34, title: 'Many files', headSha: 'truncated-sha' }),
			{ fetchImpl: truncatedFetch }
		);
		expect(truncated.truncated).toBe(true);
		expect(truncated.files.modified).toHaveLength(500);

		const dedupConfig: MockConfig = {
			contents: {},
			prFiles: {
				[`${REPO}#35`]: [{ filename: 'src/lib/dedup.ts', status: 'modified' }]
			}
		};
		const dedupPayload = pullRequestPayload({
			number: 35,
			title: 'Dedup before fetch',
			headSha: 'dedup-sha'
		});
		const firstDedup = await processGitHubEvent('pull_request', dedupPayload, {
			fetchImpl: makeMockFetch(dedupConfig).fetchImpl
		});
		expect(firstDedup.autopilot).toMatchObject({ triggered: true, created: true });
		let dedupFetches = 0;
		const failingDedupFetch = (async () => {
			dedupFetches += 1;
			throw new Error('fetch should not run for duplicate proposal');
		}) as unknown as typeof fetch;
		const secondDedup = await processGitHubEvent('pull_request', dedupPayload, {
			fetchImpl: failingDedupFetch
		});
		expect(secondDedup.autopilot).toMatchObject({
			triggered: true,
			created: false,
			proposalId: firstDedup.autopilot!.proposalId
		});
		expect(dedupFetches).toBe(0);
	});

	it('allows rejecting stale or deleted-page Autopilot proposals without changing pages', async () => {
		const existing = await insertPage({
			workspaceId: 'default',
			path: 'docs/api',
			title: 'API Docs',
			description: 'Existing API docs',
			icon: '',
			content: '# API Docs\n\nOriginal content.',
			tags: ['api'],
			publishState: 'published',
			visibility: 'public',
			outboundTargets: [],
			now: NOW,
			reason: 'Reject test seed'
		});
		const config: MockConfig = {
			contents: {},
			prFiles: {
				[`${REPO}#40`]: [{ filename: 'src/lib/server/reject-test.ts', status: 'modified' }]
			}
		};
		const staleProposal = await processGitHubEvent(
			'pull_request',
			pullRequestPayload({ number: 40, title: 'Stale reject', headSha: 'reject-stale-sha' }),
			{ fetchImpl: makeMockFetch(config).fetchImpl }
		);
		expect(staleProposal.autopilot).toMatchObject({ triggered: true, created: true });
		await updatePageRecord({
			workspaceId: 'default',
			id: existing.id,
			path: existing.path,
			title: existing.title,
			description: existing.description,
			icon: existing.icon,
			content: '# API Docs\n\nChanged after proposal.',
			tags: existing.tags,
			publishState: 'published',
			visibility: 'public',
			outboundTargets: [],
			now: new Date().toISOString(),
			action: 'updated',
			reason: 'Make proposal stale'
		});
		const deletedProposal = await processGitHubEvent(
			'pull_request',
			pullRequestPayload({ number: 41, title: 'Deleted reject', headSha: 'reject-deleted-sha' }),
			{
				fetchImpl: makeMockFetch({
					contents: {},
					prFiles: {
						[`${REPO}#41`]: [{ filename: 'src/lib/server/reject-test-2.ts', status: 'modified' }]
					}
				}).fetchImpl
			}
		);
		expect(deletedProposal.autopilot).toMatchObject({ triggered: true, created: true });
		await deletePageById(existing.id, 'default');
		const reviewer = { id: '', name: 'Reviewer', role: 'reviewer' };
		const staleRejected = await reviewEditProposal(
			{ proposalId: staleProposal.autopilot!.proposalId!, decision: 'reject', reviewNote: 'Stale' },
			reviewer,
			'default'
		);
		expect(staleRejected.status).toBe('rejected');
		const deletedRejected = await reviewEditProposal(
			{ proposalId: deletedProposal.autopilot!.proposalId!, decision: 'reject', reviewNote: 'Gone' },
			reviewer,
			'default'
		);
		expect(deletedRejected.status).toBe('rejected');
		expect(await findPageByPath('docs/api', 'default')).toBeNull();
	});

	it('treats every synced SHA as immutable no-op regardless of delivery header/TTL or manual page/manifest edits', async () => {
		const manifest = JSON.stringify({
			name: 'Replay Docs',
			navigation: { groups: [{ group: 'Guides', pages: ['guide'] }] }
		});
		const guideOne = `---
title: Replay Guide
description: Replay
---
# Replay Guide

VERSION_ONE
`;
		const apiRef = `---
title: Replay API
---
# Replay API

API_ONE
`;
		const contents: Record<string, string> = {
			[`${REPO}:docs/docs.json`]: manifest,
			[`${REPO}:docs/guide.md`]: guideOne,
			[`${REPO}:docs/api/reference.md`]: apiRef
		};
		const push1 = pushPayload(
			REPO,
			'refs/heads/main',
			'immutable-sha-1',
			{ added: ['docs/docs.json', 'docs/guide.md', 'docs/api/reference.md'] },
			{ before: 'immutable-base', timestamp: '2026-04-01T00:00:00Z' }
		);
		const first = await processGitHubEvent('push', push1, {
			fetchImpl: makeMockFetch({ contents }).fetchImpl,
			deliveryId: 'immutable-delivery-1'
		});
		expect(first.status).toBe('processed');
		expect(first.ok).toBe(true);
		expect(first.pages.created).toEqual(['api/reference', 'guide']);

		const guidePage = await findPageByPath('guide', 'default');
		expect(guidePage).not.toBeNull();
		await updatePageRecord({
			workspaceId: 'default',
			id: guidePage!.id,
			path: guidePage!.path,
			title: 'Manual Guide',
			description: 'manual',
			icon: '',
			content: '# Manual Guide\n\nMANUAL_EDIT',
			tags: ['manual'],
			publishState: 'published',
			visibility: 'public',
			outboundTargets: [],
			now: new Date().toISOString(),
			action: 'updated',
			reason: 'manual edit after sync'
		});
		await updateWorkspaceDocsManifest('default', { name: 'Manual Docs Manifest' });
		const manualPage = await findPageByPath('guide', 'default');
		const manualVersion = await pageVersionCount(guidePage!.id);
		expect(manualPage?.content).toContain('MANUAL_EDIT');

		// New delivery id, omitted delivery header, and delivery rows deleted (>24h TTL prune) must all no-op.
		for (const variant of [
			{ deliveryId: 'immutable-delivery-new' },
			{ deliveryId: undefined },
			{ deliveryId: 'immutable-delivery-1', clearDeliveries: true }
		]) {
			if (variant.clearDeliveries) {
				await getPool().query('DELETE FROM github_webhook_deliveries');
			}
			const mock = makeMockFetch({ contents });
			const replay = await processGitHubEvent('push', push1, {
				fetchImpl: mock.fetchImpl,
				...(variant.deliveryId ? { deliveryId: variant.deliveryId } : {})
			});
			expect(replay.status).toBe('ignored');
			expect(replay.stale).toBe(true);
			expect(replay.duplicate).toBe(true);
			expect(mock.requests).toEqual([]);
			expect((await findPageByPath('guide', 'default'))?.content).toContain('MANUAL_EDIT');
			expect((await findPageByPath('guide', 'default'))?.title).toBe('Manual Guide');
			expect(await pageVersionCount(guidePage!.id)).toBe(manualVersion);
			expect((await findWorkspaceDocsManifestBySlug('default'))?.docsManifest).toMatchObject({
				name: 'Manual Docs Manifest'
			});
		}

		const push2 = pushPayload(
			REPO,
			'refs/heads/main',
			'immutable-sha-2',
			{ removed: ['docs/api/reference.md'] },
			{ before: 'immutable-sha-1', timestamp: '2026-04-02T00:00:00Z' }
		);
		const removal = await processGitHubEvent('push', push2, {
			fetchImpl: makeMockFetch({ contents: {} }).fetchImpl,
			deliveryId: 'immutable-delivery-2'
		});
		expect(removal.ok).toBe(true);
		expect(removal.pages.deleted).toEqual(['api/reference']);
		const referencePage = await findPageByPath('api/reference', 'default');
		expect(referencePage?.publishState).toBe('draft');
		await updatePageRecord({
			workspaceId: 'default',
			id: referencePage!.id,
			path: referencePage!.path,
			title: referencePage!.title,
			description: referencePage!.description,
			icon: referencePage!.icon,
			content: referencePage!.content,
			tags: referencePage!.tags,
			publishState: 'published',
			visibility: referencePage!.visibility,
			outboundTargets: [],
			now: new Date().toISOString(),
			action: 'updated',
			reason: 'manual republish'
		});
		const republishedVersion = await pageVersionCount(referencePage!.id);
		await getPool().query('DELETE FROM github_webhook_deliveries');
		for (const deliveryId of ['immutable-delivery-2-new', undefined]) {
			const mock = makeMockFetch({ contents: {} });
			const replay = await processGitHubEvent('push', push2, {
				fetchImpl: mock.fetchImpl,
				...(deliveryId ? { deliveryId } : {})
			});
			expect(replay.status).toBe('ignored');
			expect(replay.duplicate).toBe(true);
			expect(mock.requests).toEqual([]);
			expect((await findPageByPath('api/reference', 'default'))?.publishState).toBe('published');
			expect(await pageVersionCount(referencePage!.id)).toBe(republishedVersion);
		}
	});

	it('accepts fast-forward pushes without compare and rejects stale/out-of-order pushes', async () => {
		await primeFreshnessBase();
		{
			const mock = makeMockFetch({
				contents: { ...FRESHNESS_BASE_CONTENTS, [`${REPO}:docs/guide.md`]: UPDATED_GUIDE_MD }
			});
			const fastForward = await processGitHubEvent(
				'push',
				pushPayload(
					REPO,
					'refs/heads/main',
					'fb-fast-forward',
					{ modified: ['docs/guide.md'] },
					{ before: 'fb-sha-1', timestamp: '2026-02-01T00:00:00Z' }
				),
				{ fetchImpl: mock.fetchImpl, deliveryId: 'fb-ff-delivery' }
			);
			expect(fastForward.status).toBe('processed');
			expect(fastForward.ok).toBe(true);
			expect(fastForward.pages.updated).toEqual(['guide']);
			expect(mock.requests.some((item) => item.url.includes('/compare/'))).toBe(false);
			expect((await findPageByPath('guide', 'default'))?.content).toContain(
				'Updated body from GitHub push.'
			);
			expect((await getGitHubSyncState(REPO, 'main'))?.lastSha).toBe('fb-fast-forward');
		}

		const guideBefore = await findPageByPath('guide', 'default');
		const versionsBefore = await pageVersionCount(guideBefore!.id);
		const staleScenarios: Array<{
			name: string;
			compare: MockConfig['compare'];
			forced?: boolean;
		}> = [
			{ name: 'diverged', compare: { status: 'diverged' } },
			{ name: 'behind', compare: { status: 'behind' } },
			{ name: 'identical', compare: { status: 'identical' } },
			{ name: 'forced-behind', compare: { status: 'behind' }, forced: true }
		];
		for (const scenario of staleScenarios) {
			const mock = makeMockFetch({
				contents: { ...FRESHNESS_BASE_CONTENTS, [`${REPO}:docs/guide.md`]: UPDATED_GUIDE_MD },
				compare: scenario.compare
			});
			const result = await processGitHubEvent(
				'push',
				pushPayload(
					REPO,
					'refs/heads/main',
					`fb-stale-${scenario.name}`,
					{ modified: ['docs/guide.md'] },
					{ before: 'different-before', forced: scenario.forced }
				),
				{ fetchImpl: mock.fetchImpl, deliveryId: `fb-stale-delivery-${scenario.name}` }
			);
			expect(result.status, scenario.name).toBe('ignored');
			expect(result.stale, scenario.name).toBe(true);
			expect(result.pages.updated, scenario.name).toEqual([]);
			if (scenario.compare?.status === 'identical') {
				expect(result.duplicate, scenario.name).toBe(true);
			}
			expect(mock.requests.some((item) => item.url.includes('/compare/')), scenario.name).toBe(true);
			const guide = await findPageByPath('guide', 'default');
			expect(guide?.content, scenario.name).toContain('Updated body from GitHub push.');
			expect(await pageVersionCount(guide!.id), scenario.name).toBe(versionsBefore);
			expect((await getGitHubSyncState(REPO, 'main'))?.lastSha, scenario.name).toBe('fb-fast-forward');
		}
	});

	const compareFailureScenarios: Array<{
		name: string;
		compare?: MockConfig['compare'];
		errorText: string;
	}> = [
		{ name: 'http-500', compare: { httpStatus: 500 }, errorText: 'HTTP 500' },
		{ name: 'malformed-json', compare: { raw: '{broken' }, errorText: 'invalid JSON' },
		{
			name: 'oversized',
			compare: { raw: `{"status":"ahead","pad":"${'x'.repeat(2_100_000)}"}` },
			errorText: 'size limit'
		},
		{ name: 'ambiguous-status', compare: { raw: '{"ahead_by":1}' }, errorText: 'ambiguous' },
		{ name: 'unexpected-compare-url', compare: undefined, errorText: 'HTTP 500' }
	];
	for (const scenario of compareFailureScenarios) {
		it(`fails closed with a pending resync marker when compare is unavailable (${scenario.name})`, async () => {
			await primeFreshnessBase();
			const mock = makeMockFetch({
				contents: { ...FRESHNESS_BASE_CONTENTS, [`${REPO}:docs/guide.md`]: UPDATED_GUIDE_MD },
				...(scenario.compare ? { compare: scenario.compare } : {})
			});
			const result = await processGitHubEvent(
				'push',
				pushPayload(
					REPO,
					'refs/heads/main',
					`fb-compare-fail-${scenario.name}`,
					{ modified: ['docs/guide.md'] },
					{ before: 'different-before', timestamp: '2026-02-01T00:00:00Z' }
				),
				{ fetchImpl: mock.fetchImpl, deliveryId: `fb-compare-fail-delivery-${scenario.name}` }
			);
			expect(result.status).toBe('failed');
			expect(result.ok).toBe(false);
			expect(result.stale).toBe(true);
			expect(result.errors.join(' ')).toContain(scenario.errorText);
			expect(mock.requests.some((item) => item.url.includes('/compare/'))).toBe(true);
			const guide = await findPageByPath('guide', 'default');
			expect(guide?.content).not.toContain('Updated body from GitHub push.');
			expect(await pageVersionCount(guide!.id)).toBe(1);
			const state = await getGitHubSyncState(REPO, 'main');
			expect(state?.lastSha).toBe('fb-sha-1');
			expect(state?.resyncRequired).toBe(true);
			expect(state?.resyncSha).toBe(`fb-compare-fail-${scenario.name}`);
		});
	}

	it('keeps a compare-failed push pending and blocks newer pushes until its retry succeeds (F1 leapfrog)', async () => {
		await primeFreshnessBase();
		const pushB = pushPayload(
			REPO,
			'refs/heads/main',
			'fb-leap-b',
			{ modified: ['docs/guide.md'] },
			{ before: 'different-before', forced: true }
		);
		const failedMock = makeMockFetch({
			contents: { ...FRESHNESS_BASE_CONTENTS, [`${REPO}:docs/guide.md`]: UPDATED_GUIDE_MD },
			compare: { httpStatus: 500 }
		});
		const failed = await processGitHubEvent('push', pushB, {
			fetchImpl: failedMock.fetchImpl,
			deliveryId: 'fb-leap-b-delivery'
		});
		expect(failed.status).toBe('failed');
		expect(failed.ok).toBe(false);
		expect((await findPageByPath('guide', 'default'))?.content).not.toContain(
			'Updated body from GitHub push.'
		);
		let state = await getGitHubSyncState(REPO, 'main');
		expect(state).toMatchObject({
			lastSha: 'fb-sha-1',
			resyncRequired: true,
			resyncSha: 'fb-leap-b'
		});

		const otherContent = `---
title: Other Page
description: Created after B
---
# Other Page

OTHER_BODY
`;
		const pushC = pushPayload(
			REPO,
			'refs/heads/main',
			'fb-leap-c',
			{ added: ['docs/other.md'] },
			{ before: 'fb-leap-b', timestamp: '2026-02-02T00:00:00Z' }
		);
		const blockedMock = makeMockFetch({
			contents: {
				...FRESHNESS_BASE_CONTENTS,
				[`${REPO}:docs/other.md`]: otherContent
			}
		});
		const blocked = await processGitHubEvent('push', pushC, {
			fetchImpl: blockedMock.fetchImpl,
			deliveryId: 'fb-leap-c-blocked-delivery'
		});
		expect(blocked.status).toBe('failed');
		expect(blocked.ok).toBe(false);
		expect(blocked.errors.join(' ')).toContain('Pending resync blocked');
		expect(blockedMock.requests).toEqual([]);
		expect(await findPageByPath('other', 'default')).toBeNull();
		state = await getGitHubSyncState(REPO, 'main');
		expect(state).toMatchObject({
			lastSha: 'fb-sha-1',
			resyncRequired: true,
			resyncSha: 'fb-leap-b'
		});

		// PR validation on the same repo+branch is blocked by the pending marker too.
		const blockedPr = await processGitHubEvent(
			'pull_request',
			pullRequestPayload({ number: 91, title: 'Blocked PR', headSha: 'fb-pr-blocked' }),
			{
				fetchImpl: (async () => {
					throw new Error('blocked PR must not fetch');
				}) as unknown as typeof fetch,
				deliveryId: 'fb-leap-pr-blocked-delivery'
			}
		);
		expect(blockedPr.status).toBe('failed');
		expect(blockedPr.errors.join(' ')).toContain('Manual resync required');

		const retryMock = makeMockFetch({
			contents: { ...FRESHNESS_BASE_CONTENTS, [`${REPO}:docs/guide.md`]: UPDATED_GUIDE_MD },
			compare: { status: 'ahead' }
		});
		const retried = await processGitHubEvent('push', pushB, {
			fetchImpl: retryMock.fetchImpl,
			deliveryId: 'fb-leap-b-delivery'
		});
		expect(retried.status).toBe('processed');
		expect(retried.ok).toBe(true);
		expect((await findPageByPath('guide', 'default'))?.content).toContain(
			'Updated body from GitHub push.'
		);
		state = await getGitHubSyncState(REPO, 'main');
		expect(state).toMatchObject({
			lastSha: 'fb-leap-b',
			resyncRequired: false,
			resyncSha: ''
		});

		const cMock = makeMockFetch({
			contents: {
				...FRESHNESS_BASE_CONTENTS,
				[`${REPO}:docs/other.md`]: otherContent
			}
		});
		const cResult = await processGitHubEvent('push', pushC, {
			fetchImpl: cMock.fetchImpl,
			deliveryId: 'fb-leap-c-delivery'
		});
		expect(cResult.status).toBe('processed');
		expect(cResult.ok).toBe(true);
		expect(cResult.pages.created).toEqual(['other']);
		expect((await findPageByPath('other', 'default'))?.content).toContain('OTHER_BODY');
		expect((await getGitHubSyncState(REPO, 'main'))?.lastSha).toBe('fb-leap-c');
	});

	it('does not advance state when a per-file contents fetch fails and retries the failed delivery successfully (F2)', async () => {
		await primeFreshnessBase();
		const newContent = `---
title: New Page
description: Added after base
---
# New Page

NEW_PAGE_BODY
`;
		const pushD1 = pushPayload(
			REPO,
			'refs/heads/main',
			'fb-file-fail-1',
			{ added: ['docs/new.md'] },
			{ before: 'fb-sha-1', timestamp: '2026-02-03T00:00:00Z' }
		);
		const inner = makeMockFetch({
			contents: {
				...FRESHNESS_BASE_CONTENTS,
				[`${REPO}:docs/new.md`]: newContent
			}
		});
		let failNewFetch = true;
		let newFetches = 0;
		const flakyFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url =
				typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
			if (url.includes('/contents/docs/new.md')) {
				newFetches += 1;
				if (failNewFetch) {
					return new Response(JSON.stringify({ message: 'upstream failure' }), {
						status: 500,
						headers: { 'content-type': 'application/json' }
					});
				}
			}
			return inner.fetchImpl(input, init);
		}) as unknown as typeof fetch;

		const failed = await processGitHubEvent('push', pushD1, {
			fetchImpl: flakyFetch,
			deliveryId: 'fb-file-fail-delivery'
		});
		expect(failed.status).toBe('failed');
		expect(failed.ok).toBe(false);
		expect(failed.errors.join(' ')).toContain('HTTP 500');
		expect(await findPageByPath('new', 'default')).toBeNull();
		let state = await getGitHubSyncState(REPO, 'main');
		expect(state).toMatchObject({
			lastSha: 'fb-sha-1',
			resyncRequired: true,
			resyncSha: 'fb-file-fail-1'
		});

		failNewFetch = false;
		const retried = await processGitHubEvent('push', pushD1, {
			fetchImpl: flakyFetch,
			deliveryId: 'fb-file-fail-delivery'
		});
		expect(retried.status).toBe('processed');
		expect(retried.ok).toBe(true);
		expect(retried.pages.created).toEqual(['new']);
		expect(newFetches).toBe(2);
		expect((await findPageByPath('new', 'default'))?.content).toContain('NEW_PAGE_BODY');
		state = await getGitHubSyncState(REPO, 'main');
		expect(state).toMatchObject({
			lastSha: 'fb-file-fail-1',
			resyncRequired: false,
			resyncSha: ''
		});

		const duplicate = await processGitHubEvent('push', pushD1, {
			fetchImpl: (async () => {
				throw new Error('completed duplicate must not fetch');
			}) as unknown as typeof fetch,
			deliveryId: 'fb-file-fail-delivery'
		});
		expect(duplicate.status).toBe('ignored');
		expect(duplicate.ignoredReason).toContain('Duplicate webhook delivery');
	});

	it('retries a per-file fetch failure with a fresh delivery ID after the failed delivery', async () => {
		await primeFreshnessBase();
		const newContent = `---
title: Fresh Retry Page
---
# Fresh Retry Page

FRESH_RETRY_BODY
`;
		const pushD1 = pushPayload(
			REPO,
			'refs/heads/main',
			'fb-file-new-delivery',
			{ added: ['docs/fresh.md'] },
			{ before: 'fb-sha-1' }
		);
		const inner = makeMockFetch({
			contents: {
				...FRESHNESS_BASE_CONTENTS,
				[`${REPO}:docs/fresh.md`]: newContent
			}
		});
		const failed = await processGitHubEvent('push', pushD1, {
			fetchImpl: (async () => {
				return new Response(JSON.stringify({ message: 'temporary' }), {
					status: 503,
					headers: { 'content-type': 'application/json' }
				});
			}) as unknown as typeof fetch,
			deliveryId: 'fb-file-retry-old-delivery'
		});
		expect(failed.status).toBe('failed');
		expect((await getGitHubSyncState(REPO, 'main'))?.resyncSha).toBe('fb-file-new-delivery');

		const retried = await processGitHubEvent('push', pushD1, {
			fetchImpl: inner.fetchImpl,
			deliveryId: 'fb-file-retry-new-delivery'
		});
		expect(retried.status).toBe('processed');
		expect(retried.ok).toBe(true);
		expect(retried.pages.created).toEqual(['fresh']);
		expect((await findPageByPath('fresh', 'default'))?.content).toContain('FRESH_RETRY_BODY');
		expect((await getGitHubSyncState(REPO, 'main'))?.lastSha).toBe('fb-file-new-delivery');
	});

	it('fails PR validation when a changed file fetch fails and retries the failed delivery', async () => {
		const prPayload = pullRequestPayload({
			number: 92,
			title: 'PR fetch failure',
			headSha: 'pr-fetch-fail-sha',
			headRepo: FORK_REPO
		});
		const prFiles = {
			[`${REPO}#92`]: [{ filename: 'docs/guide.md', status: 'modified' }]
		};
		const failedMock = makeMockFetch({ contents: {}, prFiles });
		const failed = await processGitHubEvent('pull_request', prPayload, {
			fetchImpl: failedMock.fetchImpl,
			deliveryId: 'pr-fetch-fail-delivery'
		});
		expect(failed.status).toBe('failed');
		expect(failed.ok).toBe(false);
		expect(failed.errors.join(' ')).toContain('HTTP 404');
		expect(await getPendingProposalCount('default')).toBe(0);

		const retryMock = makeMockFetch({
			contents: { [`${FORK_REPO}:docs/guide.md`]: PR_DOC_MD },
			prFiles
		});
		const retried = await processGitHubEvent('pull_request', prPayload, {
			fetchImpl: retryMock.fetchImpl,
			deliveryId: 'pr-fetch-fail-delivery'
		});
		expect(retried.status).toBe('processed');
		expect(retried.ok).toBe(true);
		expect(retried.autopilot).toMatchObject({ triggered: false });
		expect(retried.validation?.ok).toBe(true);
	});

	it('validates manifest page references on manifest-only pushes and PRs (Low)', async () => {
		const missingManifest = JSON.stringify({
			name: 'Missing Nav Pages',
			navigation: { groups: [{ group: 'Guides', pages: ['ghost/page'] }] }
		});
		const storedBefore = (await findWorkspaceDocsManifestBySlug('default'))?.docsManifest ?? null;
		const pushMock = makeMockFetch({
			contents: { [`${REPO}:docs/docs.json`]: missingManifest }
		});
		const push = await processGitHubEvent(
			'push',
			pushPayload(
				REPO,
				'refs/heads/main',
				'manifest-only-sha',
				{ added: ['docs/docs.json'] },
				{ before: 'manifest-only-base' }
			),
			{ fetchImpl: pushMock.fetchImpl, deliveryId: 'manifest-only-push' }
		);
		expect(push.status).toBe('failed');
		expect(push.ok).toBe(false);
		expect(push.validation?.ok).toBe(false);
		expect(
			push.validation?.issues.some(
				(item) =>
					item.code === 'invalid_manifest' &&
					item.path === 'docs/docs.json' &&
					item.message.includes('ghost/page')
			)
		).toBe(true);
		expect(push.manifest?.updated).toBe(false);
		expect((await findWorkspaceDocsManifestBySlug('default'))?.docsManifest ?? null).toEqual(
			storedBefore
		);
		expect(await getGitHubSyncState(REPO, 'main')).toBeNull();

		// The failed delivery can be retried (same delivery ID) with corrected refs.
		const validManifest = JSON.stringify({
			name: 'Valid Nav Pages',
			navigation: { groups: [{ group: 'Guides', pages: ['home'] }] }
		});
		const retryMock = makeMockFetch({
			contents: { [`${REPO}:docs/docs.json`]: validManifest }
		});
		const retried = await processGitHubEvent(
			'push',
			pushPayload(
				REPO,
				'refs/heads/main',
				'manifest-only-sha',
				{ added: ['docs/docs.json'] },
				{ before: 'manifest-only-base' }
			),
			{ fetchImpl: retryMock.fetchImpl, deliveryId: 'manifest-only-push' }
		);
		expect(retried.status).toBe('processed');
		expect(retried.ok).toBe(true);
		expect((await findWorkspaceDocsManifestBySlug('default'))?.docsManifest).toMatchObject({
			name: 'Valid Nav Pages'
		});
		expect((await getGitHubSyncState(REPO, 'main'))?.lastSha).toBe('manifest-only-sha');

		const combinedManifest = JSON.stringify({
			name: 'Combined Nav Pages',
			navigation: { groups: [{ group: 'Guides', pages: ['newpage'] }] }
		});
		const combinedMock = makeMockFetch({
			contents: {
				[`${REPO}:docs/docs.json`]: combinedManifest,
				[`${REPO}:docs/newpage.md`]: '---\ntitle: New Page\n---\n# New Page\n'
			}
		});
		const combined = await processGitHubEvent(
			'push',
			pushPayload(
				REPO,
				'refs/heads/main',
				'manifest-combined-sha',
				{ added: ['docs/docs.json', 'docs/newpage.md'] },
				{ before: 'manifest-only-sha' }
			),
			{ fetchImpl: combinedMock.fetchImpl, deliveryId: 'manifest-combined-push' }
		);
		expect(combined.status).toBe('processed');
		expect(combined.ok).toBe(true);
		expect((await findPageByPath('newpage', 'default'))?.title).toBe('New Page');
		expect((await findWorkspaceDocsManifestBySlug('default'))?.docsManifest).toMatchObject({
			name: 'Combined Nav Pages'
		});

		const prMock = makeMockFetch({
			contents: { [`${FORK_REPO}:docs/docs.json`]: missingManifest },
			prFiles: {
				[`${REPO}#93`]: [{ filename: 'docs/docs.json', status: 'modified' }]
			}
		});
		const pr = await processGitHubEvent(
			'pull_request',
			pullRequestPayload({
				number: 93,
				title: 'Manifest only PR',
				headSha: 'manifest-only-pr-sha',
				headRepo: FORK_REPO
			}),
			{ fetchImpl: prMock.fetchImpl, deliveryId: 'manifest-only-pr' }
		);
		expect(pr.status).toBe('processed');
		expect(pr.ok).toBe(false);
		expect(pr.validation?.ok).toBe(false);
		expect(
			pr.validation?.issues.some(
				(item) =>
					item.code === 'invalid_manifest' &&
					item.path === 'docs/docs.json' &&
					item.message.includes('ghost/page')
			)
		).toBe(true);
	});

	it('fails closed when one push contains ambiguous manifest candidates (M1)', async () => {
		const storedBefore = (await findWorkspaceDocsManifestBySlug('default'))?.docsManifest ?? null;
		const validManifest = JSON.stringify({
			name: 'Valid Root Manifest',
			navigation: { groups: [{ group: 'Guides', pages: ['home'] }] }
		});
		const ghostManifest = JSON.stringify({
			name: 'Ghost DocsRoot Manifest',
			navigation: { groups: [{ group: 'Ghosts', pages: ['ghost/page'] }] }
		});
		const dualPayload = pushPayload(
			REPO,
			'refs/heads/main',
			'dual-manifest-sha',
			{ added: ['docs/docs.json', 'docs.json'] },
			{ before: 'dual-manifest-base' }
		);
		const pushMock = makeMockFetch({
			contents: {
				[`${REPO}:docs/docs.json`]: validManifest,
				[`${REPO}:docs.json`]: ghostManifest
			}
		});
		const push = await processGitHubEvent('push', dualPayload, {
			fetchImpl: pushMock.fetchImpl,
			deliveryId: 'dual-manifest-delivery'
		});
		expect(push.status).toBe('failed');
		expect(push.ok).toBe(false);
		expect(push.manifest?.updated).toBe(false);
		expect(
			push.validation?.issues.some(
				(item) => item.code === 'invalid_manifest' && item.message.includes('Ambiguous')
			)
		).toBe(true);
		expect(push.errors.join(' ')).toContain('Ambiguous docs.json manifest candidates');
		expect(
			(await findWorkspaceDocsManifestBySlug('default'))?.docsManifest ?? null
		).toEqual(storedBefore);
		expect(await getGitHubSyncState(REPO, 'main')).toBeNull();

		const prMock = makeMockFetch({
			contents: {
				[`${FORK_REPO}:docs/docs.json`]: validManifest,
				[`${FORK_REPO}:docs.json`]: ghostManifest
			},
			prFiles: {
				[`${REPO}#94`]: [
					{ filename: 'docs/docs.json', status: 'modified' },
					{ filename: 'docs.json', status: 'modified' }
				]
			}
		});
		const pr = await processGitHubEvent(
			'pull_request',
			pullRequestPayload({
				number: 94,
				title: 'Ambiguous manifests',
				headSha: 'dual-manifest-pr-sha',
				headRepo: FORK_REPO
			}),
			{ fetchImpl: prMock.fetchImpl, deliveryId: 'dual-manifest-pr-delivery' }
		);
		expect(pr.ok).toBe(false);
		expect(pr.validation?.ok).toBe(false);
		expect(
			pr.validation?.issues.some(
				(item) => item.code === 'invalid_manifest' && item.message.includes('Ambiguous')
			)
		).toBe(true);
	});

	it('fails closed on ambiguous manifests before pending page add/modify/remove and retries the same delivery', async () => {
		await primeFreshnessBase();
		const storedManifestBefore = (await findWorkspaceDocsManifestBySlug('default'))?.docsManifest ?? null;
		const stateBefore = await getGitHubSyncState(REPO, 'main');
		const guideBefore = await findPageByPath('guide', 'default');
		const startBefore = await findPageByPath('guides/start', 'default');
		expect(guideBefore).not.toBeNull();
		expect(startBefore).not.toBeNull();
		const guideVersionBefore = await pageVersionCount(guideBefore!.id);
		const startVersionBefore = await pageVersionCount(startBefore!.id);

		const retryManifest = JSON.stringify({
			name: 'Retry Manifest Fixed',
			navigation: {
				groups: [
					{ group: 'Guides', pages: ['guide', 'new-page', 'api/reference'] }
				]
			}
		});
		const ghostManifest = JSON.stringify({
			name: 'Ghost Manifest',
			navigation: { groups: [{ group: 'Ghosts', pages: ['ghost/page'] }] }
		});
		const retryGuideMd = `---
title: Synced Guide
description: Synced from GitHub
tags:
  - synced
visibility: public
---
# Synced Guide

Read the [API](api/reference.md).

Updated body from GitHub push.
`;
		const newPageMd = `---
title: Retry New Page
description: Added on retry
tags:
  - synced
visibility: public
---
# Retry New Page

NEW_RETRY_PAGE_BODY
`;
		const sha = 'm1-pages-retry-sha';
		const failedMock = makeMockFetch({
			contents: {
				[`${REPO}:docs/docs.json`]: retryManifest,
				[`${REPO}:docs.json`]: ghostManifest,
				[`${REPO}:docs/guide.md`]: retryGuideMd,
				[`${REPO}:docs/new-page.md`]: newPageMd
			}
		});
		const failed = await processGitHubEvent(
			'push',
			pushPayload(
				REPO,
				'refs/heads/main',
				sha,
				{
					modified: ['docs/docs.json', 'docs/guide.md'],
					added: ['docs.json', 'docs/new-page.md'],
					removed: ['docs/guides/start.mdx']
				},
				{ before: 'fb-sha-1' }
			),
			{ fetchImpl: failedMock.fetchImpl, deliveryId: 'm1-pages-retry-delivery' }
		);
		expect(failed.status).toBe('failed');
		expect(failed.ok).toBe(false);
		expect(failed.manifest?.updated).toBe(false);
		expect(failed.pages).toEqual({
			created: [],
			updated: [],
			unchanged: [],
			deleted: []
		});
		expect(failed.files.synced).toEqual([]);
		expect(
			failed.validation?.issues.some(
				(item) => item.code === 'invalid_manifest' && item.message.includes('Ambiguous')
			)
		).toBe(true);
		expect((await findPageByPath('guide', 'default'))?.content).toBe(guideBefore!.content);
		expect(await findPageByPath('new-page', 'default')).toBeNull();
		const startAfterFailure = await findPageByPath('guides/start', 'default');
		expect(startAfterFailure?.publishState).toBe('published');
		expect(await pageVersionCount(guideBefore!.id)).toBe(guideVersionBefore);
		expect(await pageVersionCount(startBefore!.id)).toBe(startVersionBefore);
		expect((await findWorkspaceDocsManifestBySlug('default'))?.docsManifest ?? null).toEqual(
			storedManifestBefore
		);
		expect(await getGitHubSyncState(REPO, 'main')).toEqual(stateBefore);

		const retryMock = makeMockFetch({
			contents: {
				[`${REPO}:docs/docs.json`]: retryManifest,
				[`${REPO}:docs/guide.md`]: retryGuideMd,
				[`${REPO}:docs/new-page.md`]: newPageMd
			}
		});
		const retryPayload = pushPayload(
			REPO,
			'refs/heads/main',
			sha,
			{
				modified: ['docs/docs.json', 'docs/guide.md'],
				added: ['docs/new-page.md'],
				removed: ['docs/guides/start.mdx']
			},
			{ before: 'fb-sha-1' }
		);
		const retried = await processGitHubEvent('push', retryPayload, {
			fetchImpl: retryMock.fetchImpl,
			deliveryId: 'm1-pages-retry-delivery'
		});
		expect(retried.status).toBe('processed');
		expect(retried.ok).toBe(true);
		expect(retried.pages.created).toEqual(['new-page']);
		expect(retried.pages.updated).toEqual(['guide']);
		expect(retried.pages.deleted).toEqual(['guides/start']);
		expect(retried.manifest).toMatchObject({
			path: 'docs/docs.json',
			updated: true,
			errors: []
		});
		expect((await findPageByPath('guide', 'default'))?.content).toContain(
			'Updated body from GitHub push.'
		);
		const newPage = await findPageByPath('new-page', 'default');
		expect(newPage?.title).toBe('Retry New Page');
		expect(newPage?.content).toContain('NEW_RETRY_PAGE_BODY');
		expect((await findPageByPath('guides/start', 'default'))?.publishState).toBe('draft');
		expect(await pageVersionCount(guideBefore!.id)).toBe(guideVersionBefore + 1);
		expect(await pageVersionCount(startBefore!.id)).toBe(startVersionBefore + 1);
		expect((await findWorkspaceDocsManifestBySlug('default'))?.docsManifest).toMatchObject({
			name: 'Retry Manifest Fixed'
		});
		expect((await getGitHubSyncState(REPO, 'main'))?.lastSha).toBe(sha);

		const duplicate = await processGitHubEvent('push', retryPayload, {
			fetchImpl: (async () => {
				throw new Error('completed duplicate must not fetch');
			}) as unknown as typeof fetch,
			deliveryId: 'm1-pages-retry-delivery'
		});
		expect(duplicate.status).toBe('ignored');
		expect(duplicate.ignoredReason).toContain('Duplicate webhook delivery');
	});

	it('requires compare for forced pushes even when before equals lastSha (regression)', async () => {
		await primeFreshnessBase();
		const mock = makeMockFetch({
			contents: { ...FRESHNESS_BASE_CONTENTS, [`${REPO}:docs/guide.md`]: UPDATED_GUIDE_MD },
			compare: { status: 'behind' }
		});
		const forced = await processGitHubEvent(
			'push',
			pushPayload(
				REPO,
				'refs/heads/main',
				'fb-forced-ff-guard',
				{ modified: ['docs/guide.md'] },
				{ before: 'fb-sha-1', forced: true }
			),
			{ fetchImpl: mock.fetchImpl, deliveryId: 'fb-forced-ff-guard-delivery' }
		);
		expect(forced.status).toBe('ignored');
		expect(forced.stale).toBe(true);
		expect(mock.requests.some((item) => item.url.includes('/compare/'))).toBe(true);
		expect((await findPageByPath('guide', 'default'))?.content).not.toContain(
			'Updated body from GitHub push.'
		);
		expect((await getGitHubSyncState(REPO, 'main'))?.lastSha).toBe('fb-sha-1');
	});

	it('keeps the pending resync marker with CLI reset guidance when pending retry is behind', async () => {
		await primeFreshnessBase();
		const pushB = pushPayload(
			REPO,
			'refs/heads/main',
			'fb-pending-behind',
			{ modified: ['docs/guide.md'] },
			{ before: 'different-before', forced: true }
		);
		const failedMock = makeMockFetch({
			contents: { ...FRESHNESS_BASE_CONTENTS, [`${REPO}:docs/guide.md`]: UPDATED_GUIDE_MD },
			compare: { httpStatus: 500 }
		});
		const failed = await processGitHubEvent('push', pushB, {
			fetchImpl: failedMock.fetchImpl,
			deliveryId: 'fb-pending-behind-failed-delivery'
		});
		expect(failed.status).toBe('failed');

		const retryMock = makeMockFetch({
			contents: { ...FRESHNESS_BASE_CONTENTS, [`${REPO}:docs/guide.md`]: UPDATED_GUIDE_MD },
			compare: { status: 'behind' }
		});
		const retry = await processGitHubEvent('push', pushB, {
			fetchImpl: retryMock.fetchImpl,
			deliveryId: 'fb-pending-behind-retry-delivery'
		});
		expect(retry.status).toBe('ignored');
		expect(retry.stale).toBe(true);
		expect(retry.ignoredReason).toContain('pending resync marker');
		expect(retry.ignoredReason).toContain('pnpm github:sync-reset --repo acme/docs --branch main --reset');
		let state = await getGitHubSyncState(REPO, 'main');
		expect(state).toMatchObject({
			lastSha: 'fb-sha-1',
			resyncRequired: true,
			resyncSha: 'fb-pending-behind'
		});

		const reset = await resetGitHubSyncState(REPO, 'main');
		expect(reset.stateDeleted).toBe(1);
		state = await getGitHubSyncState(REPO, 'main');
		expect(state).toBeNull();
	});

	it('returns HTTP 503 from the webhook route when push sync fails with a compare failure', async () => {
		await primeFreshnessBase();
		const payload = pushPayload(
			REPO,
			'refs/heads/main',
			'route-failed-sha',
			{ modified: ['docs/guide.md'] },
			{ before: 'different-before', forced: true }
		);
		vi.stubGlobal(
			'fetch',
			(async () =>
				new Response(JSON.stringify({ message: 'compare failed' }), {
					status: 500,
					headers: { 'content-type': 'application/json' }
				})) as unknown as typeof fetch
		);
		const response = await invokeWebhook({
			rawBody: JSON.stringify(payload),
			event: 'push',
			headers: { 'x-github-delivery': 'route-failed-delivery' }
		});
		expect(response.status).toBe(503);
		expect(response.headers.get('cache-control')).toBe('no-store');
		const text = await response.text();
		expect(text).not.toContain(SECRET);
		expect(text).not.toContain('ghp_test_token');
		expect(text).not.toContain('compare?access_token');
		const report = JSON.parse(text) as Record<string, unknown>;
		expect(report.status).toBe('failed');
		expect(report.ok).toBe(false);
		expect(report.deliveryId).toBe('route-failed-delivery');
		expect(String((report.errors as string[]).join(' '))).toContain('GitHub compare API returned HTTP 500');
		expect((await getGitHubSyncState(REPO, 'main'))?.resyncRequired).toBe(true);
		// 503 is retryable by GitHub; the failed delivery ID can be reclaimed.
		const retried = await processGitHubEvent(
			'push',
			payload,
			{
				deliveryId: 'route-failed-delivery',
				fetchImpl: makeMockFetch({
					contents: { ...FRESHNESS_BASE_CONTENTS, [`${REPO}:docs/guide.md`]: UPDATED_GUIDE_MD },
					compare: { status: 'ahead' }
				}).fetchImpl
			}
		);
		expect(retried.status).toBe('processed');
		expect(retried.ok).toBe(true);
	});

	it('rejects >500-file push fan-out, records resync marker, blocks later small pushes until manual reset', async () => {
		const hugePaths = Array.from({ length: 501 }, (_, index) => `docs/file-${index}.md`);
		const hugePush = pushPayload(
			REPO,
			'refs/heads/main',
			'fanout-huge-sha',
			{ added: hugePaths },
			{ before: 'fanout-base', timestamp: '2026-05-01T00:00:00Z' }
		);
		const noFetch = (async () => {
			throw new Error('fan-out rejection must not fetch');
		}) as unknown as typeof fetch;
		const huge = await processGitHubEvent('push', hugePush, {
			fetchImpl: noFetch,
			deliveryId: 'fanout-huge-delivery'
		});
		expect(huge.status).toBe('rejected');
		expect(huge.ok).toBe(false);
		expect(huge.errors.join(' ')).toContain('maximum fan-out');
		const flaggedState = await getGitHubSyncState(REPO, 'main');
		expect(flaggedState?.resyncRequired).toBe(true);
		expect(flaggedState?.resyncReason).toContain('fan-out');

		const smallPush = pushPayload(
			REPO,
			'refs/heads/main',
			'fanout-small-sha',
			{ added: ['docs/guide.md'] },
			{ before: 'fanout-huge-sha', timestamp: '2026-05-02T00:00:00Z' }
		);
		const blockedMock = makeMockFetch({
			contents: { [`${REPO}:docs/guide.md`]: '# Guide\n\nBLOCKED_SMALL\n' }
		});
		const blocked = await processGitHubEvent('push', smallPush, {
			fetchImpl: blockedMock.fetchImpl,
			deliveryId: 'fanout-small-delivery'
		});
		expect(blocked.status).toBe('failed');
		expect(blocked.ok).toBe(false);
		expect(blocked.errors.join(' ')).toContain('Pending resync blocked');
		expect(blockedMock.requests).toEqual([]);
		expect(await findPageByPath('guide', 'default')).toBeNull();

		const reset = await resetGitHubSyncState(REPO, 'main');
		expect(reset.stateDeleted).toBeGreaterThanOrEqual(1);
		const manualMock = makeMockFetch({
			contents: { [`${REPO}:docs/guide.md`]: '# Guide\n\nMANUAL_RESYNC\n' }
		});
		const manual = await processGitHubEvent('push', smallPush, {
			fetchImpl: manualMock.fetchImpl,
			deliveryId: 'fanout-small-delivery-2'
		});
		expect(manual.status).toBe('processed');
		expect(manual.ok).toBe(true);
		expect((await findPageByPath('guide', 'default'))?.content).toContain('MANUAL_RESYNC');
	});
});
