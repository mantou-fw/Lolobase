import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import {
	countPendingProposals,
	deleteProposalsByWorkspace,
	findProposalById,
	insertEditProposal,
	listProposals,
	updateProposalReviewStatus
} from './approval.repo.js';
import { deletePageById, insertPage } from './page.repo.js';
import { insertWorkspace } from './workspace.repo.js';

loadTestEnv();

describe.skipIf(!hasTestDatabaseUrl())('approval.repo (PostgreSQL)', () => {
	const ws = 'p1-approvals';
	const other = 'p1-approvals-other';
	let pageId = '';
	let otherPageId = '';
	const now = new Date().toISOString();

	const newProposal = (overrides: Partial<Parameters<typeof insertEditProposal>[0]> = {}) => ({
		workspaceId: ws,
		pageId,
		pagePath: 'approval-page',
		baseVersionNumber: 1,
		proposedTitle: 'Proposed Title',
		proposedDescription: 'Proposed description',
		proposedIcon: '📝',
		proposedContent: '# Proposed',
		proposedTags: ['review'],
		proposedPublishState: 'draft' as const,
		reason: 'Need review',
		authorId: 'user:legacy-actor',
		authorName: 'Proposer',
		now,
		...overrides
	});

	beforeAll(async () => {
		await resetTestDatabase();
		await insertWorkspace({
			slug: ws, name: 'P1 Approvals', description: '', icon: '✅', homePath: 'home',
			showDraftsInSidebar: true, isDefault: false, now
		});
		await insertWorkspace({
			slug: other, name: 'P1 Approvals Other', description: '', icon: '✅', homePath: 'home',
			showDraftsInSidebar: true, isDefault: false, now
		});
		pageId = (
			await insertPage({
				workspaceId: ws, path: 'approval-page', title: 'Approval Page', description: '',
				icon: '', content: 'v1', tags: [], publishState: 'published', outboundTargets: [], now
			})
		).id;
		otherPageId = (
			await insertPage({
				workspaceId: other, path: 'other-page', title: 'Other Page', description: '',
				icon: '', content: 'v1', tags: [], publishState: 'published', outboundTargets: [], now
			})
		).id;
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('supports submit/list/count/find/review lifecycle scoped to workspace', async () => {
		expect(await listProposals(ws)).toEqual([]);
		expect(await countPendingProposals(ws)).toBe(0);

		const created = await insertEditProposal(newProposal());
		expect(created.workspaceId).toBe(ws);
		expect(created.pageId).toBe(pageId);
		expect(created.pagePath).toBe('approval-page');
		expect(created.status).toBe('pending');
		expect(created.authorId).toBe('');
		expect(created.authorName).toBe('Proposer');
		expect(created.proposedPublishState).toBe('draft');
		expect(created.reviewedAt).toBe('');

		const second = await insertEditProposal(
			newProposal({
				proposedTitle: 'Second Proposal',
				reason: 'Another',
				now: new Date(Date.now() + 1000).toISOString()
			})
		);
		expect(await countPendingProposals(ws)).toBe(2);
		expect((await listProposals(ws)).map((item) => item.id)).toEqual([second.id, created.id]);
		expect((await listProposals(ws, 'pending')).length).toBe(2);
		expect(await listProposals(ws, 'approved')).toEqual([]);
		expect((await findProposalById(created.id, ws))?.proposedTitle).toBe('Proposed Title');
		expect(await findProposalById(created.id, other)).toBeNull();
		expect(await findProposalById('not-a-uuid', ws)).toBeNull();

		// Cross-tenant page reference is rejected; workspace isolation prevents listing.
		await expect(
			insertEditProposal(
				newProposal({ pageId: otherPageId, workspaceId: ws, pagePath: 'other-page' })
			)
		).rejects.toThrow(/Page not found/);
		expect(await listProposals(other)).toEqual([]);

		const reviewedAt = new Date(Date.now() + 1000).toISOString();
		await expect(
			updateProposalReviewStatus(
				{
					proposalId: created.id,
					status: 'approved',
					reviewerId: 'user:admin',
					reviewerName: 'Admin',
					reviewNote: 'LGTM',
					reviewedAt
				},
				other
			)
		).rejects.toThrow(/Edit proposal not found/);

		const approved = await updateProposalReviewStatus(
			{
				proposalId: created.id,
				status: 'approved',
				reviewerId: 'user:admin',
				reviewerName: 'Admin',
				reviewNote: 'LGTM',
				reviewedAt
			},
			ws
		);
		expect(approved.status).toBe('approved');
		expect(approved.reviewerId).toBe('');
		expect(approved.reviewerName).toBe('Admin');
		expect(approved.reviewNote).toBe('LGTM');
		expect(approved.reviewedAt).toBe(reviewedAt);
		expect(await countPendingProposals(ws)).toBe(1);
		expect((await listProposals(ws, 'approved')).map((item) => item.id)).toEqual([created.id]);

		// Deleting page sets page_id NULL while preserving the snapshot proposal.
		await deletePageById(pageId, ws);
		const afterPageDelete = await findProposalById(created.id, ws);
		expect(afterPageDelete?.pageId).toBe('');
		expect(afterPageDelete?.pagePath).toBe('approval-page');

		await deleteProposalsByWorkspace(other);
		expect((await findProposalById(created.id, ws))?.id).toBe(created.id);
		await deleteProposalsByWorkspace(ws);
		expect(await listProposals(ws)).toEqual([]);
	});
});
