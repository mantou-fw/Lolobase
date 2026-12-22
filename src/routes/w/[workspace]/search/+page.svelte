<script lang="ts">
	import { Search } from '@lucide/svelte';
	import { encodePagePathForUrl } from '#lib/domain/page/page-markdown.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>{data.query ? `Search: ${data.query} ? Docs` : 'Search Docs'}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<section class="space-y-6">
	<header class="space-y-2 border-b border-border pb-5">
		<h1 class="flex items-center gap-2 text-2xl font-bold tracking-tight text-foreground">
			<Search class="size-5 text-muted-foreground" />
			<span>Search public docs</span>
		</h1>
		<form method="GET" class="flex flex-wrap gap-2">
			<input
				type="search"
				name="q"
				value={data.query}
				placeholder="Search public documentation..."
				aria-label="Search public documentation"
				class="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
			/>
			<button
				type="submit"
				class="h-9 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
			>
				Search
			</button>
		</form>
	</header>

	{#if data.query}
		<p class="text-xs text-muted-foreground">
			{data.results.length} result{data.results.length === 1 ? '' : 's'} for ?{data.query}?
		</p>
		{#if data.results.length === 0}
			<p class="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
				No public documentation pages matched your search.
			</p>
		{:else}
			<ul class="space-y-3">
				{#each data.results as result (result.path)}
					<li class="rounded-lg border border-border bg-card p-4">
						<a
							href={`/w/${encodeURIComponent(data.workspaceSlug)}/${encodePagePathForUrl(result.path)}`}
							class="text-sm font-semibold text-primary hover:underline"
						>
							{result.title}
						</a>
						<p class="mt-1 text-xs text-muted-foreground">{result.description}</p>
						<p class="mt-2 text-xs text-muted-foreground">{result.snippet}</p>
					</li>
				{/each}
			</ul>
		{/if}
	{/if}
</section>
