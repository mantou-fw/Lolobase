<script lang="ts">
	import { buildHighlightSegments } from '#lib/domain/search/fuzzy-search.js';

	interface Props {
		text: string;
		terms?: string[];
	}

	let { text, terms = [] }: Props = $props();

	let segments = $derived(buildHighlightSegments(text, terms));
</script>

{#each segments as seg, idx (idx)}
	{#if seg.highlighted}
		<mark class="rounded-xs bg-amber-300/35 px-0.5 text-foreground dark:bg-amber-400/25">
			{seg.text}
		</mark>
	{:else}
		{seg.text}
	{/if}
{/each}
