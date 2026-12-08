<script lang="ts">
	import { List } from '@lucide/svelte';
	import type { PageTocItem } from '#lib/domain/page/page.types.js';

	interface Props {
		items: PageTocItem[];
	}

	let { items }: Props = $props();
</script>

{#if items.length > 0}
	<aside class="hidden w-56 shrink-0 xl:block">
		<div class="sticky top-20 space-y-2.5">
			<div class="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
				<List class="size-3.5" />
				<span>On This Page</span>
			</div>
			<nav aria-label="Table of contents" class="space-y-1 border-l border-border pl-3 text-xs">
				{#each items as heading (heading.id)}
					<a
						href={`#${heading.id}`}
						class="block truncate py-0.5 text-muted-foreground transition-colors hover:text-foreground"
						style:padding-left={`${Math.max(0, heading.depth - 2) * 10}px`}
					>
						{heading.text}
					</a>
				{/each}
			</nav>
		</div>
	</aside>
{/if}
