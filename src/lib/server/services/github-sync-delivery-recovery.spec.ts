import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({ failNextInsert: false }));

vi.mock('../repositories/page.repo.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../repositories/page.repo.js')>();
	return {
		...actual,
		insertPage: async (...args: Parameters<typeof actual.insertPage>) => {
			if (mockState.failNextInsert) {
				mockState.failNextInsert = false;
				throw new Error('injected page write failure');
			}
			return actual.insertPage(...args);
		}
	};
});

import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { findPageByPath } from '../repositories/page.repo.js';
import {
	claimGitHubDelivery,
	completeGitHubDelivery,
	failGitHubDelivery,
	getGitHubSyncState,
	resetGitHubSyncState
} from '../repositories/github-sync.repo.js';
import { processGitHubEvent } from './github-sync.service.js';

loadTestEnv();

const REPO = 'acme/docs';
const ENV_KEYS = [
	'GITHUB_WEBHOOK_SECRET',
	'GITHUB_SYNC_TOKEN',
	'GITHUB_API_URL',
	'GITHUB_SYNC_REPOS_JSON',
	'GITHUB_SYNC_WORKSPACE_SLUG'
] as const;

const GUIDE_CONTENT = `---
title: Recovery Guide
description: Delivery recovery
---
# Recovery Guide

Recovered page content.
`;

function makeContentsFetch(contents: Record<string, string>): typeof fetch {
	return (async (input: RequestInfo | URL) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
		const parsed = new URL(url);
		const match = /^\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/.exec(parsed.pathname);
		if (match) {
			const filePath = decodeURIComponent(match[2]!);
			const content = contents[`${match[1]}:${filePath}`];
			if (content !== undefined) {
				return new Response(
					JSON.stringify({
						type: 'file',
						encoding: 'base64',
						content: Buffer.from(content, 'utf8').toString('base64')
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
		}
		return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
	}) as unknown as typeof fetch;
}

const savedEnv: Record<string, string | undefined> = {};

describe.skipIf(!hasTestDatabaseUrl())('GitHub delivery claim recovery (M1c)', () => {
	beforeAll(() => {
		for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
	});

	beforeEach(async () => {
		mockState.failNextInsert = false;
		process.env.GITHUB_WEBHOOK_SECRET = 'recovery-test-secret';
		process.env.GITHUB_SYNC_TOKEN = '';
		process.env.GITHUB_API_URL = 'https://github.test';
		process.env.GITHUB_SYNC_WORKSPACE_SLUG = 'default';
		process.env.GITHUB_SYNC_REPOS_JSON = JSON.stringify({
			[REPO]: { workspaceSlug: 'default', branches: ['main'], docsRoot: 'docs' }
		});
		await resetTestDatabase();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		for (const key of ENV_KEYS) {
			if (savedEnv[key] === undefined) delete process.env[key];
			else process.env[key] = savedEnv[key];
		}
		await closeTestDatabase();
	});

	it('reclaims a failed delivery ID after a thrown write and keeps completed duplicates blocked', async () => {
		const payload = {
			repository: { full_name: REPO },
			ref: 'refs/heads/main',
			before: 'recovery-base',
			after: 'recovery-sha-1',
			commits: [{ added: ['docs/guide.md'], modified: [], removed: [] }]
		};
		const fetchImpl = makeContentsFetch({ [`${REPO}:docs/guide.md`]: GUIDE_CONTENT });

		mockState.failNextInsert = true;
		const failed = await processGitHubEvent('push', payload, {
			fetchImpl,
			deliveryId: 'recovery-delivery-1'
		});
		expect(failed.status).toBe('failed');
		expect(failed.ok).toBe(false);
		expect(failed.errors.join(' ')).toContain('injected page write failure');
		expect(await findPageByPath('guide', 'default')).toBeNull();
		const pendingState = await getGitHubSyncState(REPO, 'main');
		expect(pendingState?.lastSha).toBe('');
		expect(pendingState?.resyncRequired).toBe(true);
		expect(pendingState?.resyncSha).toBe('recovery-sha-1');

		const retry = await processGitHubEvent('push', payload, {
			fetchImpl,
			deliveryId: 'recovery-delivery-1'
		});
		expect(retry.status).toBe('processed');
		expect(retry.ok).toBe(true);
		expect(retry.pages.created).toEqual(['guide']);
		const retryPage = await findPageByPath('guide', 'default');
		expect(retryPage?.content).toContain('Recovered page content.');
		const syncedState = await getGitHubSyncState(REPO, 'main');
		expect(syncedState?.lastSha).toBe('recovery-sha-1');
		expect(syncedState?.resyncRequired).toBe(false);
		expect(syncedState?.resyncSha).toBe('');

		let fetches = 0;
		const failingFetch = (async () => {
			fetches += 1;
			throw new Error('duplicate completed delivery must not fetch');
		}) as unknown as typeof fetch;
		const duplicate = await processGitHubEvent('push', payload, {
			fetchImpl: failingFetch,
			deliveryId: 'recovery-delivery-1'
		});
		expect(duplicate.status).toBe('ignored');
		expect(duplicate.ignoredReason).toContain('Duplicate webhook delivery');
		expect(fetches).toBe(0);
	});

	it('reclaims stale processing claims after the timeout while in-flight claims stay blocked', async () => {
		const base = new Date('2026-03-01T00:00:00Z');
		const first = await claimGitHubDelivery({
			deliveryId: 'claim-timeout-delivery',
			event: 'push',
			repo: REPO,
			branch: 'main',
			now: base,
			ttlMs: 60 * 60 * 1000,
			processingTimeoutMs: 60_000
		});
		expect(first.claimed).toBe(true);
		expect(first.claimToken).toBeTruthy();
		const inFlight = await claimGitHubDelivery({
			deliveryId: 'claim-timeout-delivery',
			event: 'push',
			repo: REPO,
			branch: 'main',
			now: new Date(base.getTime() + 30_000),
			ttlMs: 60 * 60 * 1000,
			processingTimeoutMs: 60_000
		});
		expect(inFlight).toMatchObject({ claimed: false, reason: 'in_flight' });
		const stale = await claimGitHubDelivery({
			deliveryId: 'claim-timeout-delivery',
			event: 'push',
			repo: REPO,
			branch: 'main',
			now: new Date(base.getTime() + 120_000),
			ttlMs: 60 * 60 * 1000,
			processingTimeoutMs: 60_000
		});
		expect(stale.claimed).toBe(true);
		expect(stale.claimToken).toBeTruthy();
		expect(stale.claimToken).not.toBe(first.claimToken);

		// A stale claimant cannot complete or fail the newly claimed delivery.
		await completeGitHubDelivery(
			'claim-timeout-delivery',
			first.claimToken!,
			new Date(base.getTime() + 121_000)
		);
		await failGitHubDelivery(
			'claim-timeout-delivery',
			first.claimToken!,
			new Date(base.getTime() + 122_000)
		);
		const fencedInFlight = await claimGitHubDelivery({
			deliveryId: 'claim-timeout-delivery',
			event: 'push',
			repo: REPO,
			branch: 'main',
			now: new Date(base.getTime() + 130_000),
			ttlMs: 60 * 60 * 1000,
			processingTimeoutMs: 60_000
		});
		expect(fencedInFlight).toMatchObject({ claimed: false, reason: 'in_flight' });

		await completeGitHubDelivery(
			'claim-timeout-delivery',
			stale.claimToken!,
			new Date(base.getTime() + 131_000)
		);
		const completed = await claimGitHubDelivery({
			deliveryId: 'claim-timeout-delivery',
			event: 'push',
			repo: REPO,
			branch: 'main',
			now: new Date(base.getTime() + 180_000),
			ttlMs: 60 * 60 * 1000,
			processingTimeoutMs: 60_000
		});
		expect(completed).toMatchObject({ claimed: false, reason: 'completed' });
	});

	it('scopes manual delivery reset to the requested repo+branch', async () => {
		const base = new Date('2026-03-02T00:00:00Z');
		const mainClaim = await claimGitHubDelivery({
			deliveryId: 'reset-main-delivery',
			event: 'push',
			repo: REPO,
			branch: 'main',
			now: base,
			ttlMs: 60 * 60 * 1000,
			processingTimeoutMs: 60_000
		});
		const featureClaim = await claimGitHubDelivery({
			deliveryId: 'reset-feature-delivery',
			event: 'push',
			repo: REPO,
			branch: 'feature',
			now: base,
			ttlMs: 60 * 60 * 1000,
			processingTimeoutMs: 60_000
		});
		expect(mainClaim.claimed).toBe(true);
		expect(featureClaim.claimed).toBe(true);

		const reset = await resetGitHubSyncState(REPO, 'main');
		expect(reset.deliveriesDeleted).toBe(1);
		const mainAfterReset = await claimGitHubDelivery({
			deliveryId: 'reset-main-delivery',
			event: 'push',
			repo: REPO,
			branch: 'main',
			now: new Date(base.getTime() + 1_000),
			ttlMs: 60 * 60 * 1000,
			processingTimeoutMs: 60_000
		});
		expect(mainAfterReset.claimed).toBe(true);
		const featureStillInFlight = await claimGitHubDelivery({
			deliveryId: 'reset-feature-delivery',
			event: 'push',
			repo: REPO,
			branch: 'feature',
			now: new Date(base.getTime() + 1_000),
			ttlMs: 60 * 60 * 1000,
			processingTimeoutMs: 60_000
		});
		expect(featureStillInFlight).toMatchObject({ claimed: false, reason: 'in_flight' });
	});
});
