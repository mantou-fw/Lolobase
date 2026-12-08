<script lang="ts">
	import { Clock, FileText } from '@lucide/svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { formatRelativeDate } from '#lib/domain/format.js';
	import type { SearchResult } from '#lib/domain/page/page.types.js';
	import HighlightedText from './HighlightedText.svelte';

	interface Props {
		result: SearchResult;
	}

	let { result }: Props = $props();

	let terms = $derived(result.matchedTerms ?? []);
</script>

<a href={`/${result.path}`} class="block transition-transform hover:-translate-y-0.5">
	<Card.Root class="hover:border-primary/40">
		<Card.Header class="pb-2">
			<div class="flex items-start justify-between gap-2">
				<div class="min-w-0">
					<Card.Title class="flex items-center gap-2 text-base">
						<span class="flex size-5 shrink-0 items-center justify-center">
							<FileText class="size-4 text-muted-foreground" />
						</span>
						<span class="truncate">
							<HighlightedText text={result.title} {terms} />
						</span>
					</Card.Title>
					<p class="mt-0.5 font-mono text-xs text-muted-foreground">
						/<HighlightedText text={result.path} {terms} />
					</p>
				</div>
				<div class="flex shrink-0 items-center gap-1.5">
					{#if result.matchType === 'fuzzy'}
						<Badge variant="outline" class="h-5 px-1.5 text-[10px] text-amber-600 dark:text-amber-300">
							Fuzzy
						</Badge>
					{/if}
					{#if result.publishState === 'draft'}
						<Badge variant="secondary">Draft</Badge>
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
