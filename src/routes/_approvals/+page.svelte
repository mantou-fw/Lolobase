<script lang="ts">
	import { Check, Clock, FileDiff, GitPullRequest, X } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import VersionDiffView from '#lib/components/history/VersionDiffView.svelte';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import EmptyState from '#lib/components/shared/EmptyState.svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { formatRelativeDate } from '#lib/domain/format.js';
	import { computeLineDiff, summarizeDiff } from '#lib/domain/page/page-diff.js';
	import {
		fetchEditProposals,
		reviewEditProposalCommand
	} from '#lib/remote/approvals.remote.js';
	import { fetchAuthSession } from '#lib/remote/auth.remote.js';

	let statusFilter = $state<'pending' | 'approved' | 'rejected' | 'all'>('pending');
	let expandedId = $state<string | null>(null);
	let reviewNotes = $state<Record<string, string>>({});
	let isBusy = $state(false);

	async function handleReview(proposalId: string, decision: 'approve' | 'reject') {
		isBusy = true;
		try {
			await reviewEditProposalCommand({
				proposalId,
				decision,
				reviewNote: reviewNotes[proposalId]?.trim() || ''
			});
			toast.success(
				decision === 'approve' ? 'Edit approved and published' : 'Edit proposal rejected'
			);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to review proposal');
		} finally {
			isBusy = false;
		}
	}
</script>

<svelte:head>
	<title>Pending Approvals · Wiki KB</title>
</svelte:head>

<div class="space-y-6">
	<div class="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
		<div class="space-y-1">
			<h1 class="flex items-center gap-2 text-2xl font-bold tracking-tight">
				<GitPullRequest class="size-6 shrink-0 text-muted-foreground" />
				<span>Edits & Pending Approvals</span>
			</h1>
			<p class="text-sm text-muted-foreground">
				Inspect proposed changes line-by-line before publishing them to your workspace
			</p>
		</div>

		<div class="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
			{#each ['pending', 'approved', 'rejected', 'all'] as tab (tab)}
				<Button
					type="button"
					variant={statusFilter === tab ? 'secondary' : 'ghost'}
					size="sm"
					class="h-7 px-3 text-xs capitalize"
					onclick={() => (statusFilter = tab as typeof statusFilter)}
				>
					{tab}
				</Button>
			{/each}
		</div>
	</div>

	<AsyncBoundary>
		{@const session = await fetchAuthSession()}
		{@const proposals = await fetchEditProposals(statusFilter)}

		{#if proposals.length === 0}
			<EmptyState
				icon={GitPullRequest}
				title={`No ${statusFilter === 'all' ? '' : `${statusFilter} `}edit proposals`}
				description="Editors or viewers can submit proposed changes from any page editor using 'Submit for Approval'."
			/>
		{:else}
			<div class="space-y-4">
				{#each proposals as proposal (proposal.id)}
					{@const isExpanded = expandedId === proposal.id || proposals.length === 1}
					{@const diffLines = computeLineDiff(proposal.currentContent, proposal.proposedContent)}
					{@const diffSummary = summarizeDiff(diffLines)}

					<Card.Root id={proposal.id} class="scroll-mt-20">
						<Card.Header class="pb-3">
							<div class="flex flex-wrap items-start justify-between gap-3">
								<div class="min-w-0 space-y-1">
									<div class="flex flex-wrap items-center gap-2">
										<a
											href={`/${proposal.pagePath}`}
											class="text-base font-semibold hover:underline"
										>
											{proposal.proposedTitle}
										</a>
										<Badge
											variant={proposal.status === 'pending'
												? 'default'
												: proposal.status === 'approved'
													? 'secondary'
													: 'destructive'}
											class="capitalize"
										>
											{proposal.status}
										</Badge>
									</div>
									<div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
										<span class="font-mono">/{proposal.pagePath}</span>
										<span>Proposed by <strong>{proposal.authorName}</strong></span>
										<span class="flex items-center gap-1">
											<Clock class="size-3" />
											{formatRelativeDate(proposal.createdAt)}
										</span>
									</div>
									{#if proposal.reason}
										<p class="text-xs text-foreground/85">Reason: {proposal.reason}</p>
									{/if}
								</div>

								<Button
									type="button"
									variant="outline"
									size="sm"
									class="h-8 gap-1.5 text-xs"
									onclick={() =>
										(expandedId = expandedId === proposal.id ? null : proposal.id)}
								>
									<FileDiff class="size-3.5" />
									{isExpanded ? 'Hide Diff' : 'Inspect Diff'}
								</Button>
							</div>
						</Card.Header>

						{#if isExpanded}
							<Card.Content class="space-y-4 pt-0">
								<VersionDiffView
									lines={diffLines}
									summary={diffSummary}
									fromLabel={`Current (v${proposal.baseVersionNumber})`}
									toLabel="Proposed Edit"
								/>

								{#if proposal.status === 'pending'}
									{#if session.canApproveEdits}
										<div class="flex flex-wrap items-center gap-2">
											<Input
												value={reviewNotes[proposal.id] ?? ''}
												oninput={(e) => (reviewNotes[proposal.id] = e.currentTarget.value)}
												placeholder="Optional review note..."
												class="h-8 flex-1 text-xs"
											/>
											<Button
												type="button"
												size="sm"
												class="h-8 gap-1.5 text-xs"
												disabled={isBusy}
												onclick={() => handleReview(proposal.id, 'approve')}
											>
												<Check class="size-3.5" />
												Approve & Publish
											</Button>
											<Button
												type="button"
												variant="destructive"
												size="sm"
												class="h-8 gap-1.5 text-xs"
												disabled={isBusy}
												onclick={() => handleReview(proposal.id, 'reject')}
											>
												<X class="size-3.5" />
												Reject
											</Button>
										</div>
									{:else}
										<p class="text-xs text-muted-foreground">
											Sign in with an Admin account to approve or reject this proposal.
										</p>
									{/if}
								{:else if proposal.reviewerName}
									<p class="text-xs text-muted-foreground">
										{proposal.status === 'approved' ? 'Approved' : 'Rejected'} by
										<strong>{proposal.reviewerName}</strong>
										{#if proposal.reviewNote}
											— "{proposal.reviewNote}"
										{/if}
									</p>
								{/if}
							</Card.Content>
						{/if}
					</Card.Root>
				{/each}
			</div>
		{/if}
	</AsyncBoundary>
</div>
