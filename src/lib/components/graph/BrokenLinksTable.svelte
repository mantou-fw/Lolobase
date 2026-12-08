<script lang="ts">
	import { AlertTriangle, FilePlus2 } from '@lucide/svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import type { BrokenLinkItem } from '#lib/domain/graph/graph.types.js';

	interface Props {
		brokenLinks: BrokenLinkItem[];
	}

	let { brokenLinks }: Props = $props();
</script>

<Card.Root>
	<Card.Header class="pb-3">
		<Card.Title class="flex items-center gap-2 text-base">
			<AlertTriangle class="size-4 text-amber-500" />
			Broken Internal Links ({brokenLinks.length})
		</Card.Title>
		<Card.Description>
			WikiLinks or relative paths pointing to pages that do not exist yet
		</Card.Description>
	</Card.Header>
	<Card.Content>
		{#if brokenLinks.length === 0}
			<p class="text-sm text-muted-foreground">All internal links resolve to valid pages.</p>
		{:else}
			<div class="divide-y divide-border rounded-md border border-border">
				{#each brokenLinks as link (`${link.sourcePath}->${link.targetPath}`)}
					<div class="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-sm">
						<div class="min-w-0">
							<a href={`/${link.sourcePath}`} class="font-medium hover:underline">
								{link.sourceTitle}
							</a>
							<span class="mx-2 text-muted-foreground">→</span>
							<code class="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-destructive">
								/{link.targetPath}
							</code>
						</div>
						<Button
							href={`/_new?path=${encodeURIComponent(link.targetPath)}`}
							variant="outline"
							size="sm"
							class="h-7 gap-1 text-xs"
						>
							<FilePlus2 class="size-3.5" />
							Create Page
						</Button>
					</div>
				{/each}
			</div>
		{/if}
	</Card.Content>
</Card.Root>
