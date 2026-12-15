<script lang="ts">
	import { CheckSquare, Clock, FileText, Search, StickyNote } from '@lucide/svelte';
	import HighlightedText from '#lib/components/search/HighlightedText.svelte';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import EmptyState from '#lib/components/shared/EmptyState.svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { formatRelativeDate } from '#lib/domain/format.js';
	import type { UnifiedSearchScope } from '#lib/domain/search/unified-search.types.js';
	import { searchWorkspaceAll } from '#lib/remote/search.remote.js';
	import { fetchAllTags } from '#lib/remote/tags.remote.js';

	let queryText = $state('');
	let debouncedQuery = $state('');
	$effect(() => {
		const value = queryText.trim().slice(0, 200);
		const timer = setTimeout(() => debouncedQuery = value, 180);
		return () => clearTimeout(timer);
	});
	let scope = $state<UnifiedSearchScope>('all');
	let publishState = $state<'all' | 'published' | 'draft'>('all');
	let selectedTags = $state<string[]>([]);

	const scopeOptions: Array<{ value: UnifiedSearchScope; label: string }> = [
		{ value: 'all', label: 'All' },
		{ value: 'page', label: 'Pages' },
		{ value: 'note', label: 'Notes' },
		{ value: 'task', label: 'Tasks' }
	];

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
		<h1 class="text-2xl font-bold tracking-tight">Search Workspace</h1>
		<p class="text-sm text-muted-foreground">
			Find pages, notes and tasks, or <a class="font-medium text-foreground underline underline-offset-4" href="/_work">ask a question in your daily brief</a>.
		</p>
	</div>

	<div class="space-y-3">
		<div class="flex flex-col gap-3 xl:flex-row">
			<div class="relative flex-1">
				<Search class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
				<Input
					bind:value={queryText}
					maxlength={200}
					aria-label="Search workspace"
					placeholder="Type keywords, paths, notes, tasks, or tags..."
					class="pl-9"
				/>
			</div>

			<div class="inline-flex rounded-md border border-border bg-muted/40 p-1">
				{#each scopeOptions as option (option.value)}
					<Button
						type="button"
						variant={scope === option.value ? 'secondary' : 'ghost'}
						size="sm"
						class="h-7 px-3 text-xs"
						onclick={() => (scope = option.value)}
					>
						{option.label}
					</Button>
				{/each}
			</div>

			{#if scope === 'all' || scope === 'page'}
				<div class="inline-flex rounded-md border border-border bg-muted/40 p-1">
					{#each ['all', 'published', 'draft'] as stateOption (stateOption)}
						<Button
							type="button"
							variant={publishState === stateOption ? 'secondary' : 'ghost'}
							size="sm"
							class="h-7 px-2.5 text-xs capitalize"
							onclick={() => (publishState = stateOption as 'all' | 'published' | 'draft')}
						>
							{stateOption}
						</Button>
					{/each}
				</div>
			{/if}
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
		{@const results = await searchWorkspaceAll({
			query: debouncedQuery,
			scope,
			tags: selectedTags,
			publishState,
			limit: 60
		})}
		{#if results.length === 0}
			<EmptyState
				icon={Search}
				title="No matching items found"
				description="Try broadening your keywords, switching scope, or clearing active tag filters."
			/>
		{:else}
			<div class="space-y-3">
				<p class="text-xs text-muted-foreground">
					Showing {results.length} {results.length === 1 ? 'result' : 'results'}
				</p>
				<div class="grid gap-3">
					{#each results as result (`${result.kind}:${result.id}`)}
						{@const terms = result.matchedTerms ?? []}
						<a href={result.href} class="block transition-transform hover:-translate-y-0.5">
							<Card.Root class="hover:border-primary/40">
								<Card.Header class="pb-2">
									<div class="flex flex-wrap items-start justify-between gap-2">
										<div class="min-w-0">
											<Card.Title class="flex items-center gap-2 text-base">
												<span class="flex size-5 shrink-0 items-center justify-center">
													{#if result.kind === 'note'}
														<StickyNote class="size-4 text-amber-500" />
													{:else if result.kind === 'task'}
														<CheckSquare class="size-4 text-sky-500" />
													{:else}
														<FileText class="size-4 text-muted-foreground" />
													{/if}
												</span>
												<span class="truncate">
													<HighlightedText text={result.title} {terms} />
												</span>
											</Card.Title>
											<p class="mt-0.5 font-mono text-xs text-muted-foreground">
												<HighlightedText text={result.subtitle} {terms} />
											</p>
										</div>
										<div class="flex flex-wrap items-center gap-1.5">
											<Badge variant="outline" class="h-5 px-1.5 text-[10px] capitalize">
												{result.kind}
											</Badge>
											{#if result.matchType === 'fuzzy'}
												<Badge
													variant="outline"
													class="h-5 px-1.5 text-[10px] text-amber-600 dark:text-amber-300"
												>
													Fuzzy
												</Badge>
											{/if}
											{#if result.badge}
												<Badge variant="secondary" class="h-5 px-1.5 text-[10px]">{result.badge}</Badge>
											{/if}
											{#if result.secondaryBadge}
												<Badge variant="outline" class="h-5 px-1.5 text-[10px] uppercase">
													{result.secondaryBadge}
												</Badge>
											{/if}
											<span class="flex items-center gap-1 text-xs text-muted-foreground">
												<Clock class="size-3" />
												{formatRelativeDate(result.updatedAt)}
											</span>
										</div>
									</div>
								</Card.Header>
								<Card.Content class="space-y-2.5 pt-0">
									{#if result.snippet}
										<p class="line-clamp-2 text-sm text-muted-foreground">
											<HighlightedText text={result.snippet} {terms} />
										</p>
									{/if}
									{#if result.tags.length > 0}
										<div class="flex flex-wrap gap-1.5">
											{#each result.tags as tag (tag)}
												<Badge variant="outline" class="text-[11px]">#{tag}</Badge>
											{/each}
										</div>
									{/if}
								</Card.Content>
							</Card.Root>
						</a>
					{/each}
				</div>
			</div>
		{/if}
	</AsyncBoundary>
</div>
