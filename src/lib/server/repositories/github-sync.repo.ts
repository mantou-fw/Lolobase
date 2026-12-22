import { and, eq, lt } from 'drizzle-orm';
import { db, withTx } from '../db/client.js';
import {
	githubSyncCommits,
	githubSyncState,
	githubWebhookDeliveries
} from '../db/schema.js';

export const GITHUB_DELIVERY_TTL_MS = 24 * 60 * 60 * 1000;

export interface GitHubSyncStateEntry {
	repo: string;
	branch: string;
	lastSha: string;
	lastBeforeSha: string;
	lastCommitAt: string | null;
	lastSyncedAt: string;
}

export async function consumeGitHubDelivery(input: {
	deliveryId: string;
	event?: string;
	repo?: string;
	ttlMs?: number;
	now?: Date;
}): Promise<{ accepted: boolean; duplicate: boolean }> {
	const deliveryId = input.deliveryId.trim().slice(0, 255);
	if (!deliveryId) return { accepted: true, duplicate: false };
	const now = input.now ?? new Date();
	const ttlMs = Math.max(60_000, input.ttlMs ?? GITHUB_DELIVERY_TTL_MS);
	const expiresAt = new Date(now.getTime() + ttlMs);
	return withTx(async (tx) => {
		await tx
			.delete(githubWebhookDeliveries)
			.where(lt(githubWebhookDeliveries.expiresAt, now));
		const inserted = await tx
			.insert(githubWebhookDeliveries)
			.values({
				deliveryId,
				event: (input.event ?? '').slice(0, 80),
				repo: (input.repo ?? '').slice(0, 300),
				receivedAt: now,
				expiresAt
			})
			.onConflictDoNothing({ target: githubWebhookDeliveries.deliveryId })
			.returning({ id: githubWebhookDeliveries.id });
		return inserted.length > 0
			? { accepted: true, duplicate: false }
			: { accepted: false, duplicate: true };
	});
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
	const found = row[0];
	if (!found) return null;
	return {
		repo: found.repo,
		branch: found.branch,
		lastSha: found.lastSha,
		lastBeforeSha: found.lastBeforeSha,
		lastCommitAt: found.lastCommitAt ? found.lastCommitAt.toISOString() : null,
		lastSyncedAt: found.lastSyncedAt.toISOString()
	};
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
					updatedAt: now
				})
				.where(eq(githubSyncState.id, existing.id))
				.returning();
			if (!updated) throw new Error('Failed to update GitHub sync state');
			return {
				repo: updated.repo,
				branch: updated.branch,
				lastSha: updated.lastSha,
				lastBeforeSha: updated.lastBeforeSha,
				lastCommitAt: updated.lastCommitAt ? updated.lastCommitAt.toISOString() : null,
				lastSyncedAt: updated.lastSyncedAt.toISOString()
			};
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
				createdAt: now,
				updatedAt: now
			})
			.returning();
		if (!created) throw new Error('Failed to create GitHub sync state');
		return {
			repo: created.repo,
			branch: created.branch,
			lastSha: created.lastSha,
			lastBeforeSha: created.lastBeforeSha,
			lastCommitAt: created.lastCommitAt ? created.lastCommitAt.toISOString() : null,
			lastSyncedAt: created.lastSyncedAt.toISOString()
		};
	});
}
