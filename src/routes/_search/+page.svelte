<script lang="ts">
	import { Search } from '@lucide/svelte';
	import SearchResultCard from '#lib/components/search/SearchResultCard.svelte';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import EmptyState from '#lib/components/shared/EmptyState.svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { searchWikiPages } from '#lib/remote/search.remote.js';
	import { fetchAllTags } from '#lib/remote/tags.remote.js';

	let queryText = $state('');
	let publishState = $state<'all' | 'published' | 'draft'>('all');
	let selectedTags = $state<string[]>([]);

	function toggleTag(tag: string) {
		if (selectedTags.includes(tag)) {
			selectedTags = selectedTags.filter((item) => item !== tag);
		} else {
			selectedTags = [...selectedTags, tag];
		}
	}
</script>

<svelte:head>
	<title>Search · Wiki KB</title>
</svelte:head>

<div class="space-y-6">
	<div class="space-y-1">
		<h1 class="text-2xl font-bold tracking-tight">Search Knowledge Base</h1>
		<p class="text-sm text-muted-foreground">
			Hybrid SurrealDB BM25 full-text + fuzzy search (supports typos, acronyms, CJK, paths, and tags)
		</p>
	</div>

	<div class="space-y-3">
		<div class="flex flex-col gap-3 sm:flex-row">
			<div class="relative flex-1">
				<Search class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
				<Input
					bind:value={queryText}
					placeholder="Type keywords, paths, or tags..."
					class="pl-9"
				/>
			</div>

			<div class="inline-flex rounded-md border border-border bg-muted/40 p-1">
				{#each ['all', 'published', 'draft'] as stateOption (stateOption)}
					<Button
						type="button"
						variant={publishState === stateOption ? 'secondary' : 'ghost'}
						size="sm"
						class="h-7 px-3 text-xs capitalize"
						onclick={() => (publishState = stateOption as 'all' | 'published' | 'draft')}
					>
						{stateOption}
					</Button>
				{/each}
			</div>
		</div>

		<AsyncBoundary compact>
			{@const allTags = await fetchAllTags()}
			{#if allTags.length > 0}
				<div class="flex flex-wrap items-center gap-1.5">
					<span class="mr-1 text-xs text-muted-foreground">Filter by tag:</span>
					{#each allTags as item (item.tag)}
						{@const active = selectedTags.includes(item.tag)}
						<button type="button" onclick={() => toggleTag(item.tag)}>
							<Badge variant={active ? 'default' : 'outline'} class="cursor-pointer">
								#{item.tag} ({item.count})
							</Badge>
						</button>
					{/each}
				</div>
			{/if}
		</AsyncBoundary>
	</div>

	<AsyncBoundary>
		{@const results = await searchWikiPages({
			query: queryText,
			tags: selectedTags,
			publishState,
			limit: 50
		})}
		{#if results.length === 0}
			<EmptyState
				icon={Search}
				title="No matching pages found"
				description="Try broadening your keywords or clearing active tag filters."
			/>
		{:else}
			<div class="space-y-3">
				<p class="text-xs text-muted-foreground">
					Showing {results.length} {results.length === 1 ? 'result' : 'results'}
				</p>
				<div class="grid gap-3">
					{#each results as result (result.id)}
						<SearchResultCard {result} />
					{/each}
				</div>
			</div>
		{/if}
	</AsyncBoundary>
</div>
