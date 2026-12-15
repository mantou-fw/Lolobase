import { command, query } from '$app/server';
import {
	approvalStatusFilterSchema,
	reviewEditProposalSchema,
	submitEditProposalSchema
} from '#lib/domain/approval/approval.schema.js';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import {
	getPendingProposalCount,
	listWorkspaceProposals,
	reviewEditProposal,
	submitEditProposal
} from '#lib/server/services/approval.service.js';
import { fetchHomePage, fetchPageByPath, fetchSidebarTree } from './pages.remote.js';

export const fetchEditProposals = query(approvalStatusFilterSchema, async (status) => {
	const actor = await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return listWorkspaceProposals(workspace, status, actor.rbacRole);
});

export const fetchPendingProposalCount = query(async () => {
	const actor = await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return getPendingProposalCount(workspace, actor.rbacRole);
});

export const submitEditProposalCommand = command(submitEditProposalSchema, async (input) => {
	const actor = await assertPermission('approvals:submit');
	const workspace = await resolveActiveWorkspaceSlug();
	const created = await submitEditProposal(input, actor, workspace);
	await Promise.all([
		fetchPendingProposalCount().refresh(),
		fetchEditProposals('pending').refresh(),
		fetchEditProposals('all').refresh()
	]);
	return created;
});

export const reviewEditProposalCommand = command(reviewEditProposalSchema, async (input) => {
	const reviewer = await assertPermission('approvals:review');
	const workspace = await resolveActiveWorkspaceSlug();
	const reviewed = await reviewEditProposal(input, reviewer, workspace);
	await Promise.all([
		fetchPendingProposalCount().refresh(),
		fetchEditProposals('pending').refresh(),
		fetchEditProposals('all').refresh(),
		fetchSidebarTree().refresh(),
		fetchHomePage().refresh(),
		fetchPageByPath(reviewed.pagePath).refresh()
	]);
	return reviewed;
});
