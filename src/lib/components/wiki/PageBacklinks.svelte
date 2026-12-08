<script lang="ts">
	import { ArrowLeftRight, ArrowUpRight } from '@lucide/svelte';
	import * as Card from '#lib/components/ui/card/index.js';
	import type { PageLinkRef } from '#lib/domain/page/page.types.js';

	interface Props {
		backlinks: PageLinkRef[];
		outboundLinks: PageLinkRef[];
	}

	let { backlinks, outboundLinks }: Props = $props();
</script>

{#if backlinks.length > 0 || outboundLinks.length > 0}
	<section class="mt-10 grid gap-4 border-t border-border pt-6 md:grid-cols-2">
		<Card.Root>
			<Card.Header class="pb-2">
				<Card.Title class="flex items-center gap-1.5 text-sm font-semibold">
					<ArrowLeftRight class="size-4 text-muted-foreground" />
					Backlinks ({backlinks.length})
				</Card.Title>
				<Card.Description class="text-xs">Pages linking to this page</Card.Description>
			</Card.Header>
			<Card.Content>
				{#if backlinks.length === 0}
					<p class="text-xs text-muted-foreground">No other pages link here yet.</p>
				{:else}
					<ul class="space-y-1.5">
						{#each backlinks as ref (ref.id)}
							<li>
								<a
									href={`/${ref.path}`}
									class="flex flex-col rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-muted"
								>
									<span class="font-medium text-foreground">{ref.title}</span>
									<span class="font-mono text-xs text-muted-foreground">/{ref.path}</span>
								</a>
							</li>
						{/each}
					</ul>
				{/if}
			</Card.Content>
		</Card.Root>

		<Card.Root>
			<Card.Header class="pb-2">
				<Card.Title class="flex items-center gap-1.5 text-sm font-semibold">
					<ArrowUpRight class="size-4 text-muted-foreground" />
					Linked Pages ({outboundLinks.length})
				</Card.Title>
				<Card.Description class="text-xs">Internal pages referenced here</Card.Description>
			</Card.Header>
			<Card.Content>
				{#if outboundLinks.length === 0}
					<p class="text-xs text-muted-foreground">No internal page references.</p>
				{:else}
					<ul class="space-y-1.5">
						{#each outboundLinks as ref (ref.id)}
							<li>
								<a
									href={`/${ref.path}`}
									class="flex flex-col rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-muted"
								>
									<span class="font-medium text-foreground">{ref.title}</span>
									<span class="font-mono text-xs text-muted-foreground">/{ref.path}</span>
								</a>
							</li>
						{/each}
					</ul>
				{/if}
			</Card.Content>
		</Card.Root>
	</section>
{/if}
