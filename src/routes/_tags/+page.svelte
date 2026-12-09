<script lang="ts">
	import { page } from '$app/state';
	import { FileText, Pencil, Tags, Trash2 } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import EmptyState from '#lib/components/shared/EmptyState.svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { formatRelativeDate } from '#lib/domain/format.js';
	import {
		deleteTagCommand,
		fetchAllTags,
		fetchPagesByTags,
		renameTagCommand
	} from '#lib/remote/tags.remote.js';

	let selectedTags = $state<string[]>([]);
	let initializedFromQuery = $state(false);
	let renameDialogOpen = $state(false);
	let renameFrom = $state('');
	let renameTo = $state('');
	let isMutating = $state(false);

	$effect(() => {
		if (initializedFromQuery) return;
		const param = page.url.searchParams.get('t');
		if (param) {
			selectedTags = param
				.split(',')
				.map((t) => t.trim())
				.filter(Boolean);
		}
		initializedFromQuery = true;
	});

	function toggleTag(tag: string) {
		if (selectedTags.includes(tag)) {
			selectedTags = selectedTags.filter((item) => item !== tag);
		} else {
			selectedTags = [...selectedTags, tag];
		}
	}

	function openRename(tag: string) {
		renameFrom = tag;
		renameTo = tag;
		renameDialogOpen = true;
	}

	async function handleRenameSubmit(event: SubmitEvent) {
		event.preventDefault();
		isMutating = true;
		try {
			const res = await renameTagCommand({ fromTag: renameFrom, toTag: renameTo });
			selectedTags = selectedTags.map((t) => (t === renameFrom ? renameTo : t));
			renameDialogOpen = false;
			toast.success(`Renamed #${renameFrom} across ${res.updatedPages} page(s)`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to rename tag');
		} finally {
			isMutating = false;
		}
	}

	async function handleDeleteTag(tag: string) {
		isMutating = true;
		try {
			const res = await deleteTagCommand({ tag });
			selectedTags = selectedTags.filter((t) => t !== tag);
			toast.success(`Removed #${tag} from ${res.updatedPages} page(s)`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to delete tag');
		} finally {
			isMutating = false;
		}
	}
</script>

<svelte:head>
	<title>Tags · Lolobase</title>
</svelte:head>

<div class="space-y-6">
	<div class="space-y-1">
		<h1 class="text-2xl font-bold tracking-tight">Tags Directory</h1>
		<p class="text-sm text-muted-foreground">
			Browse, filter, rename, or clean up tags across your knowledge base
		</p>
	</div>

	<AsyncBoundary>
		{@const tags = await fetchAllTags()}
		{#if tags.length === 0}
			<EmptyState
				icon={Tags}
				title="No tags yet"
				description="Add tags to any page in the editor to organize topics here."
			/>
		{:else}
			<div class="flex flex-wrap gap-2">
				{#each tags as item (item.tag)}
					{@const isSelected = selectedTags.includes(item.tag)}
					<div
						class="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors {isSelected
							? 'border-primary bg-primary text-primary-foreground'
							: 'border-border bg-card'}"
					>
						<button type="button" onclick={() => toggleTag(item.tag)} class="font-medium">
							#{item.tag}
							<span class="ml-1 opacity-75">({item.count})</span>
						</button>
						<button
							type="button"
							onclick={() => openRename(item.tag)}
							disabled={isMutating}
							class="ml-1 rounded p-0.5 opacity-60 hover:opacity-100"
							aria-label={`Rename tag ${item.tag}`}
						>
							<Pencil class="size-3" />
						</button>
						<button
							type="button"
							onclick={() => handleDeleteTag(item.tag)}
							disabled={isMutating}
							class="rounded p-0.5 opacity-60 hover:opacity-100"
							aria-label={`Delete tag ${item.tag}`}
						>
							<Trash2 class="size-3" />
						</button>
					</div>
				{/each}
			</div>

			<AsyncBoundary>
				{@const matchedPages = await fetchPagesByTags(selectedTags)}
				<div class="space-y-3">
					<div class="flex items-center justify-between">
						<h2 class="text-sm font-semibold text-muted-foreground">
							{selectedTags.length > 0
								? `Pages tagged ${selectedTags.map((t) => `#${t}`).join(' + ')} (${matchedPages.length})`
								: `All Pages (${matchedPages.length})`}
						</h2>
						{#if selectedTags.length > 0}
							<Button variant="ghost" size="sm" onclick={() => (selectedTags = [])}>
								Clear Filter
							</Button>
						{/if}
					</div>

					<div class="grid gap-3 md:grid-cols-2">
						{#each matchedPages as item (item.id)}
							<a href={`/${item.path}`} class="block">
								<Card.Root class="h-full hover:border-primary/40">
									<Card.Header class="pb-2">
										<Card.Title class="flex items-center gap-2 text-base">
											<span class="flex size-5 shrink-0 items-center justify-center text-base leading-none">
												{#if item.icon}
													{item.icon}
												{:else}
													<FileText class="size-4 text-muted-foreground" />
												{/if}
											</span>
											<span class="truncate">{item.title}</span>
										</Card.Title>
										<Card.Description class="font-mono text-xs">/{item.path}</Card.Description>
									</Card.Header>
									<Card.Content class="space-y-2 pt-0">
										{#if item.description}
											<p class="line-clamp-2 text-xs text-muted-foreground">{item.description}</p>
										{/if}
										<div class="flex flex-wrap items-center justify-between gap-2">
											<div class="flex flex-wrap gap-1">
												{#each item.tags as tag (tag)}
													<Badge variant="secondary" class="text-[10px]">#{tag}</Badge>
												{/each}
											</div>
											<span class="text-[11px] text-muted-foreground">
												{formatRelativeDate(item.updatedAt)}
											</span>
										</div>
									</Card.Content>
								</Card.Root>
							</a>
						{/each}
					</div>
				</div>
			</AsyncBoundary>
		{/if}
	</AsyncBoundary>
</div>

<Dialog.Root bind:open={renameDialogOpen}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>Rename Tag #{renameFrom}</Dialog.Title>
			<Dialog.Description>
				Updates every page carrying this tag in a single operation.
			</Dialog.Description>
		</Dialog.Header>
		<form onsubmit={handleRenameSubmit} class="space-y-4">
			<div class="space-y-1.5">
				<Label for="rename-tag-input">New Tag Name</Label>
				<Input id="rename-tag-input" bind:value={renameTo} required />
			</div>
			<Dialog.Footer>
				<Button type="button" variant="outline" onclick={() => (renameDialogOpen = false)}>
					Cancel
				</Button>
				<Button type="submit" disabled={isMutating}>Rename Tag</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
