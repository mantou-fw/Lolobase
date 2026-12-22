import { and, eq, lt } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { db, withTx } from '../db/client.js';
import {
	githubSyncCommits,
	githubSyncState,
	githubWebhookDeliveries
} from '../db/schema.js';

export const GITHUB_DELIVERY_TTL_MS = 24 * 60 * 60 * 1000;
export const GITHUB_DELIVERY_PROCESSING_TIMEOUT_MS = 5 * 60 * 1000;

export interface GitHubSyncStateEntry {
	repo: string;
	branch: string;
	lastSha: string;
	lastBeforeSha: string;
	lastCommitAt: string | null;
	lastSyncedAt: string;
	resyncRequired: boolean;
	resyncReason: string;
	resyncSha: string;
}

export interface GitHubDeliveryClaim {
	claimed: boolean;
	duplicate: boolean;
	reason?: 'completed' | 'in_flight';
	claimToken?: string;
}

function mapState(row: typeof githubSyncState.$inferSelect): GitHubSyncStateEntry {
	return {
		repo: row.repo,
		branch: row.branch,
		lastSha: row.lastSha,
		lastBeforeSha: row.lastBeforeSha,
		lastCommitAt: row.lastCommitAt ? row.lastCommitAt.toISOString() : null,
		lastSyncedAt: row.lastSyncedAt.toISOString(),
		resyncRequired: row.resyncRequired,
		resyncReason: row.resyncReason,
		resyncSha: row.resyncSha
	};
}

export async function claimGitHubDelivery(input: {
	deliveryId: string;
	event?: string;
	repo?: string;
	branch?: string;
	ttlMs?: number;
	processingTimeoutMs?: number;
	now?: Date;
}): Promise<GitHubDeliveryClaim> {
	const deliveryId = input.deliveryId.trim().slice(0, 255);
	if (!deliveryId) return { claimed: true, duplicate: false };
	const now = input.now ?? new Date();
	const ttlMs = Math.max(60_000, input.ttlMs ?? GITHUB_DELIVERY_TTL_MS);
	const processingTimeoutMs = Math.max(
		10_000,
		input.processingTimeoutMs ?? GITHUB_DELIVERY_PROCESSING_TIMEOUT_MS
	);
	const expiresAt = new Date(now.getTime() + ttlMs);
	const event = (input.event ?? '').slice(0, 80);
	const repo = (input.repo ?? '').trim().toLowerCase().slice(0, 300);
	const branch = (input.branch ?? '').trim().slice(0, 200);
	return withTx(async (tx) => {
		await tx
			.delete(githubWebhookDeliveries)
			.where(lt(githubWebhookDeliveries.expiresAt, now));
		const [existing] = await tx
			.select()
			.from(githubWebhookDeliveries)
			.where(eq(githubWebhookDeliveries.deliveryId, deliveryId))
			.limit(1)
			.for('update');
		if (existing) {
			if (existing.status === 'completed') {
				return { claimed: false, duplicate: true, reason: 'completed' };
			}
			if (existing.status === 'processing') {
				const claimedAtMs = (existing.claimedAt ?? existing.receivedAt).getTime();
				if (now.getTime() - claimedAtMs < processingTimeoutMs) {
					return { claimed: false, duplicate: true, reason: 'in_flight' };
				}
			}
			const claimToken = randomUUID();
			await tx
				.update(githubWebhookDeliveries)
				.set({
					event,
					repo,
					branch,
					status: 'processing',
					claimToken,
					claimedAt: now,
					completedAt: null,
					expiresAt
				})
				.where(eq(githubWebhookDeliveries.id, existing.id));
			return { claimed: true, duplicate: false, claimToken };
		}
		const claimToken = randomUUID();
		const inserted = await tx
			.insert(githubWebhookDeliveries)
			.values({
				deliveryId,
				event,
				repo,
				branch,
				status: 'processing',
				claimToken,
				claimedAt: now,
				completedAt: null,
				receivedAt: now,
				expiresAt
			})
			.onConflictDoNothing({ target: githubWebhookDeliveries.deliveryId })
			.returning({ id: githubWebhookDeliveries.id });
		return inserted.length > 0
			? { claimed: true, duplicate: false, claimToken }
			: { claimed: false, duplicate: true, reason: 'in_flight' };
	});
}

export async function completeGitHubDelivery(
	deliveryId: string,
	claimToken: string,
	now: Date = new Date()
): Promise<void> {
	const id = deliveryId.trim().slice(0, 255);
	if (!id || !claimToken) return;
	await db
		.update(githubWebhookDeliveries)
		.set({ status: 'completed', completedAt: now })
		.where(
			and(
				eq(githubWebhookDeliveries.deliveryId, id),
				eq(githubWebhookDeliveries.status, 'processing'),
				eq(githubWebhookDeliveries.claimToken, claimToken)
			)
		);
}

export async function failGitHubDelivery(
	deliveryId: string,
	claimToken: string,
	now: Date = new Date()
): Promise<void> {
	const id = deliveryId.trim().slice(0, 255);
	if (!id || !claimToken) return;
	await db
		.update(githubWebhookDeliveries)
		.set({ status: 'failed', completedAt: now })
		.where(
			and(
				eq(githubWebhookDeliveries.deliveryId, id),
				eq(githubWebhookDeliveries.status, 'processing'),
				eq(githubWebhookDeliveries.claimToken, claimToken)
			)
		);
}

export async function getGitHubSyncState(
	repo: string,
	branch: string
): Promise<GitHubSyncStateEntry | null> {
	const normalizedRepo = repo.trim().toLowerCase();
	const row = await db
		.select()
		.from(githubSyncState)
		.where(and(eq(githubSyncState.repo, normalizedRepo), eq(githubSyncState.branch, branch)))
		.limit(1);
	return row[0] ? mapState(row[0]) : null;
}

export async function hasGitHubSyncedCommit(
	repo: string,
	branch: string,
	sha: string
): Promise<boolean> {
	if (!sha) return false;
	const normalizedRepo = repo.trim().toLowerCase();
	const rows = await db
		.select({ id: githubSyncCommits.id })
		.from(githubSyncCommits)
		.where(
			and(
				eq(githubSyncCommits.repo, normalizedRepo),
				eq(githubSyncCommits.branch, branch),
				eq(githubSyncCommits.sha, sha)
			)
		)
		.limit(1);
	return rows.length > 0;
}

export async function recordGitHubSyncState(input: {
	repo: string;
	branch: string;
	sha: string;
	beforeSha?: string;
	commitAt?: string | null;
	now?: Date;
}): Promise<GitHubSyncStateEntry> {
	const normalizedRepo = input.repo.trim().toLowerCase();
	const now = input.now ?? new Date();
	const commitDate = input.commitAt ? new Date(input.commitAt) : null;
	const validCommitDate = commitDate && !Number.isNaN(commitDate.getTime()) ? commitDate : null;
	const beforeSha = (input.beforeSha ?? '').slice(0, 80);
	return withTx(async (tx) => {
		await tx
			.insert(githubSyncCommits)
			.values({
				repo: normalizedRepo,
				branch: input.branch,
				sha: input.sha,
				commitAt: validCommitDate,
				syncedAt: now
			})
			.onConflictDoNothing({
				target: [githubSyncCommits.repo, githubSyncCommits.branch, githubSyncCommits.sha]
			});
		const [existing] = await tx
			.select()
			.from(githubSyncState)
			.where(
				and(
					eq(githubSyncState.repo, normalizedRepo),
					eq(githubSyncState.branch, input.branch)
				)
			)
			.limit(1);
		if (existing) {
			const [updated] = await tx
				.update(githubSyncState)
				.set({
					lastSha: input.sha,
					lastBeforeSha: beforeSha,
					lastCommitAt: validCommitDate ?? existing.lastCommitAt,
					lastSyncedAt: now,
					resyncRequired: false,
					resyncReason: '',
					resyncSha: '',
					updatedAt: now
				})
				.where(eq(githubSyncState.id, existing.id))
				.returning();
			if (!updated) throw new Error('Failed to update GitHub sync state');
			return mapState(updated);
		}
		const [created] = await tx
			.insert(githubSyncState)
			.values({
				repo: normalizedRepo,
				branch: input.branch,
				lastSha: input.sha,
				lastBeforeSha: beforeSha,
				lastCommitAt: validCommitDate,
				lastSyncedAt: now,
				resyncRequired: false,
				resyncReason: '',
				resyncSha: '',
				createdAt: now,
				updatedAt: now
			})
			.returning();
		if (!created) throw new Error('Failed to create GitHub sync state');
		return mapState(created);
	});
}

export async function markGitHubSyncResyncRequired(input: {
	repo: string;
	branch: string;
	reason: string;
	resyncSha?: string;
	now?: Date;
}): Promise<void> {
	const normalizedRepo = input.repo.trim().toLowerCase();
	const now = input.now ?? new Date();
	const reason = input.reason.slice(0, 500);
	const resyncSha = (input.resyncSha ?? '').trim().slice(0, 80);
	await withTx(async (tx) => {
		const [existing] = await tx
			.select()
			.from(githubSyncState)
			.where(
				and(
					eq(githubSyncState.repo, normalizedRepo),
					eq(githubSyncState.branch, input.branch)
				)
			)
			.limit(1);
		if (existing) {
			await tx
				.update(githubSyncState)
				.set({ resyncRequired: true, resyncReason: reason, resyncSha, updatedAt: now })
				.where(eq(githubSyncState.id, existing.id));
			return;
		}
		await tx
			.insert(githubSyncState)
			.values({
				repo: normalizedRepo,
				branch: input.branch,
				lastSha: '',
				lastBeforeSha: '',
				lastCommitAt: null,
				lastSyncedAt: now,
				resyncRequired: true,
				resyncReason: reason,
				resyncSha,
				createdAt: now,
				updatedAt: now
			})
			.onConflictDoNothing({
				target: [githubSyncState.repo, githubSyncState.branch]
			});
	});
}

/** Explicit operator-only manual reset for same-SHA resync / force-rewind policy. */
export async function resetGitHubSyncState(repo: string, branch: string): Promise<{
	stateDeleted: number;
	historyDeleted: number;
	deliveriesDeleted: number;
}> {
	const normalizedRepo = repo.trim().toLowerCase();
	return withTx(async (tx) => {
		const states = await tx
			.delete(githubSyncState)
			.where(
				and(eq(githubSyncState.repo, normalizedRepo), eq(githubSyncState.branch, branch))
			)
			.returning({ id: githubSyncState.id });
		const commits = await tx
			.delete(githubSyncCommits)
			.where(
				and(
					eq(githubSyncCommits.repo, normalizedRepo),
					eq(githubSyncCommits.branch, branch)
				)
			)
			.returning({ id: githubSyncCommits.id });
		const deliveries = await tx
			.delete(githubWebhookDeliveries)
			.where(
				and(
					eq(githubWebhookDeliveries.repo, normalizedRepo),
					eq(githubWebhookDeliveries.branch, branch)
				)
			)
			.returning({ id: githubWebhookDeliveries.id });
		return {
			stateDeleted: states.length,
			historyDeleted: commits.length,
			deliveriesDeleted: deliveries.length
		};
	});
}
