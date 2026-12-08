<script lang="ts">
	import {
		CheckCircle2,
		CircleDot,
		MessageSquare,
		Quote,
		Reply,
		Send,
		Trash2,
		X
	} from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { formatRelativeDate } from '#lib/domain/format.js';
	import {
		createCommentCommand,
		deleteCommentCommand,
		fetchPageComments,
		resolveCommentCommand
	} from '#lib/remote/comments.remote.js';

	interface Props {
		pagePath: string;
		pendingQuote: string;
		onClearQuote: () => void;
	}

	let { pagePath, pendingQuote, onClearQuote }: Props = $props();

	let filter = $state<'all' | 'annotations' | 'open' | 'resolved'>('all');
	let newBody = $state('');
	let replyingToId = $state<string | null>(null);
	let replyBody = $state('');
	let isBusy = $state(false);

	async function handleAddComment(event: SubmitEvent) {
		event.preventDefault();
		if (!newBody.trim()) return;
		isBusy = true;
		try {
			await createCommentCommand({
				pagePath,
				body: newBody.trim(),
				quoteText: pendingQuote.trim(),
				parentId: '',
				sectionId: ''
			});
			newBody = '';
			onClearQuote();
			toast.success(pendingQuote ? 'Annotation added' : 'Comment posted');
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to post comment');
		} finally {
			isBusy = false;
		}
	}

	async function handleReplySubmit(event: SubmitEvent, parentId: string) {
		event.preventDefault();
		if (!replyBody.trim()) return;
		isBusy = true;
		try {
			await createCommentCommand({
				pagePath,
				body: replyBody.trim(),
				parentId,
				quoteText: '',
				sectionId: ''
			});
			replyBody = '';
			replyingToId = null;
			toast.success('Reply posted');
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to post reply');
		} finally {
			isBusy = false;
		}
	}

	async function handleToggleResolve(commentId: string, resolved: boolean) {
		isBusy = true;
		try {
			await resolveCommentCommand({ commentId, resolved });
			await fetchPageComments(pagePath).refresh();
			toast.success(resolved ? 'Marked resolved' : 'Reopened thread');
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to update status');
		} finally {
			isBusy = false;
		}
	}

	async function handleDelete(commentId: string) {
		isBusy = true;
		try {
			await deleteCommentCommand({ commentId });
			await fetchPageComments(pagePath).refresh();
			toast.success('Comment deleted');
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to delete comment');
		} finally {
			isBusy = false;
		}
	}
</script>

<section id="comments-section" class="mt-10 space-y-4 border-t border-border pt-6">
	<div class="flex flex-wrap items-center justify-between gap-3">
		<div class="flex items-center gap-2">
			<MessageSquare class="size-4 text-muted-foreground" />
			<h2 class="text-base font-semibold">Comments & Annotations</h2>
		</div>

		<div class="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-xs">
			{#each ['all', 'annotations', 'open', 'resolved'] as opt (opt)}
				<Button
					type="button"
					variant={filter === opt ? 'secondary' : 'ghost'}
					size="sm"
					class="h-7 px-2.5 text-xs capitalize"
					onclick={() => (filter = opt as typeof filter)}
				>
					{opt}
				</Button>
			{/each}
		</div>
	</div>

	<Card.Root>
		<Card.Content class="p-4">
			<form onsubmit={handleAddComment} class="space-y-3">
				{#if pendingQuote}
					<div
						class="flex items-start justify-between gap-2 rounded-md border-l-2 border-primary bg-muted/50 px-3 py-2 text-xs"
					>
						<div class="flex items-start gap-2">
							<Quote class="mt-0.5 size-3.5 shrink-0 text-primary" />
							<span class="italic text-foreground/90">"{pendingQuote}"</span>
						</div>
						<button
							type="button"
							onclick={onClearQuote}
							class="rounded p-0.5 text-muted-foreground hover:text-foreground"
							aria-label="Clear quoted selection"
						>
							<X class="size-3.5" />
						</button>
					</div>
				{/if}

				<Textarea
					bind:value={newBody}
					placeholder={pendingQuote
						? 'Write an annotation for the selected text...'
						: 'Add a comment or highlight any text in the article to annotate it...'}
					class="min-h-20 text-sm"
					required
				/>

				<div class="flex items-center justify-between gap-2">
					<span class="text-xs text-muted-foreground">
						Tip: Highlight text in the page above to attach an inline annotation.
					</span>
					<Button type="submit" size="sm" disabled={isBusy} class="gap-1.5">
						<Send class="size-3.5" />
						{pendingQuote ? 'Add Annotation' : 'Post Comment'}
					</Button>
				</div>
			</form>
		</Card.Content>
	</Card.Root>

	<AsyncBoundary compact>
		{@const threads = await fetchPageComments(pagePath)}
		{@const filtered = threads.filter((t) => {
			if (filter === 'annotations') return Boolean(t.root.quoteText);
			if (filter === 'open') return !t.root.isResolved;
			if (filter === 'resolved') return t.root.isResolved;
			return true;
		})}

		{#if filtered.length === 0}
			<p class="py-4 text-center text-xs text-muted-foreground">
				{threads.length === 0
					? 'No comments or annotations on this page yet.'
					: 'No threads match the selected filter.'}
			</p>
		{:else}
			<div class="space-y-3">
				{#each filtered as thread (thread.root.id)}
					<Card.Root class={thread.root.isResolved ? 'opacity-70' : ''}>
						<Card.Content class="space-y-3 p-4">
							{#if thread.root.quoteText}
								<div
									class="flex items-start gap-2 rounded-md border-l-2 border-primary/70 bg-muted/40 px-3 py-1.5 text-xs italic text-muted-foreground"
								>
									<Quote class="mt-0.5 size-3 shrink-0 text-primary" />
									<span>"{thread.root.quoteText}"</span>
								</div>
							{/if}

							<div class="flex items-start justify-between gap-2">
								<div class="space-y-1">
									<div class="flex flex-wrap items-center gap-2 text-xs">
										<span class="font-semibold text-foreground">{thread.root.authorName}</span>
										<span class="text-muted-foreground">
											{formatRelativeDate(thread.root.createdAt)}
										</span>
										{#if thread.root.quoteText}
											<Badge variant="outline" class="text-[10px]">Annotation</Badge>
										{/if}
										{#if thread.root.isResolved}
											<Badge variant="secondary" class="gap-1 text-[10px]">
												<CheckCircle2 class="size-3 text-emerald-500" />
												Resolved
											</Badge>
										{/if}
									</div>
									<p class="whitespace-pre-wrap text-sm text-foreground">{thread.root.body}</p>
								</div>

								<div class="flex shrink-0 items-center gap-1">
									<Button
										type="button"
										variant="ghost"
										size="sm"
										class="h-7 gap-1 px-2 text-xs"
										onclick={() =>
											(replyingToId = replyingToId === thread.root.id ? null : thread.root.id)}
									>
										<Reply class="size-3.5" />
										Reply
									</Button>
									<Button
										type="button"
										variant="ghost"
										size="sm"
										class="h-7 gap-1 px-2 text-xs"
										disabled={isBusy}
										onclick={() => handleToggleResolve(thread.root.id, !thread.root.isResolved)}
									>
										{#if thread.root.isResolved}
											<CircleDot class="size-3.5" />
											Reopen
										{:else}
											<CheckCircle2 class="size-3.5" />
											Resolve
										{/if}
									</Button>
									<Button
										type="button"
										variant="ghost"
										size="icon"
										class="size-7 text-muted-foreground hover:text-destructive"
										disabled={isBusy}
										onclick={() => handleDelete(thread.root.id)}
										aria-label="Delete comment"
									>
										<Trash2 class="size-3.5" />
									</Button>
								</div>
							</div>

							{#if thread.replies.length > 0}
								<div class="ml-4 space-y-2 border-l border-border pl-4">
									{#each thread.replies as reply (reply.id)}
										<div class="flex items-start justify-between gap-2 text-sm">
											<div class="space-y-0.5">
												<div class="flex items-center gap-2 text-xs">
													<span class="font-medium">{reply.authorName}</span>
													<span class="text-muted-foreground">
														{formatRelativeDate(reply.createdAt)}
													</span>
												</div>
												<p class="whitespace-pre-wrap text-sm text-foreground/90">{reply.body}</p>
											</div>
											<Button
												type="button"
												variant="ghost"
												size="icon"
												class="size-6 shrink-0 text-muted-foreground hover:text-destructive"
												disabled={isBusy}
												onclick={() => handleDelete(reply.id)}
												aria-label="Delete reply"
											>
												<Trash2 class="size-3" />
											</Button>
										</div>
									{/each}
								</div>
							{/if}

							{#if replyingToId === thread.root.id}
								<form
									onsubmit={(e) => handleReplySubmit(e, thread.root.id)}
									class="ml-4 flex gap-2 border-l border-border pl-4"
								>
									<Textarea
										bind:value={replyBody}
										placeholder="Write a reply..."
										class="min-h-14 flex-1 text-xs"
										required
									/>
									<Button type="submit" size="sm" disabled={isBusy} class="self-end">Send</Button>
								</form>
							{/if}
						</Card.Content>
					</Card.Root>
				{/each}
			</div>
		{/if}
	</AsyncBoundary>
</section>
