<script lang="ts">
	import { AlertTriangle, FileText, Link2, Network, Unlink } from '@lucide/svelte';
	import BrokenLinksTable from '#lib/components/graph/BrokenLinksTable.svelte';
	import KnowledgeGraphCanvas from '#lib/components/graph/KnowledgeGraphCanvas.svelte';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import EmptyState from '#lib/components/shared/EmptyState.svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { fetchKnowledgeGraph } from '#lib/remote/graph.remote.js';
</script>

<svelte:head>
	<title>Knowledge Graph · Lolobase</title>
</svelte:head>

<div class="space-y-6">
	<div class="space-y-1">
		<h1 class="text-2xl font-bold tracking-tight">Knowledge Graph</h1>
		<p class="text-sm text-muted-foreground">
			Powered by SurrealDB native <code class="font-mono text-xs">links_to</code> graph relations — click any node to open its page
		</p>
	</div>

	<AsyncBoundary>
		{@const graph = await fetchKnowledgeGraph()}

		<div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
			<Card.Root>
				<Card.Content class="flex items-center justify-between p-4">
					<div>
						<p class="text-xs text-muted-foreground">Pages (Nodes)</p>
						<p class="text-2xl font-bold">{graph.nodes.length}</p>
					</div>
					<FileText class="size-5 text-muted-foreground" />
				</Card.Content>
			</Card.Root>
			<Card.Root>
				<Card.Content class="flex items-center justify-between p-4">
					<div>
						<p class="text-xs text-muted-foreground">Graph Edges</p>
						<p class="text-2xl font-bold">{graph.edges.length}</p>
					</div>
					<Link2 class="size-5 text-muted-foreground" />
				</Card.Content>
			</Card.Root>
			<Card.Root>
				<Card.Content class="flex items-center justify-between p-4">
					<div>
						<p class="text-xs text-muted-foreground">Orphan Pages</p>
						<p class="text-2xl font-bold">{graph.orphanPaths.length}</p>
					</div>
					<Unlink class="size-5 text-muted-foreground" />
				</Card.Content>
			</Card.Root>
			<Card.Root>
				<Card.Content class="flex items-center justify-between p-4">
					<div>
						<p class="text-xs text-muted-foreground">Broken Links</p>
						<p class="text-2xl font-bold">{graph.brokenLinks.length}</p>
					</div>
					<AlertTriangle class="size-5 text-amber-500" />
				</Card.Content>
			</Card.Root>
		</div>

		{#if graph.nodes.length === 0}
			<EmptyState
				icon={Network}
				title="Graph is empty"
				description="Create pages and connect them using [[path]] WikiLinks to grow your knowledge graph."
			/>
		{:else}
			<KnowledgeGraphCanvas {graph} />
		{/if}

		<div class="grid gap-6 lg:grid-cols-2">
			<BrokenLinksTable brokenLinks={graph.brokenLinks} />

			<Card.Root>
				<Card.Header class="pb-3">
					<Card.Title class="flex items-center gap-2 text-base">
						<Unlink class="size-4 text-muted-foreground" />
						Orphan Pages ({graph.orphanPaths.length})
					</Card.Title>
					<Card.Description>Pages with zero incoming or outgoing internal links</Card.Description>
				</Card.Header>
				<Card.Content>
					{#if graph.orphanPaths.length === 0}
						<p class="text-sm text-muted-foreground">Every page is connected to the graph.</p>
					{:else}
						<div class="flex flex-wrap gap-2">
							{#each graph.orphanPaths as orphanPath (orphanPath)}
								<a href={`/${orphanPath}`}>
									<Badge variant="outline" class="font-mono hover:bg-muted">/{orphanPath}</Badge>
								</a>
							{/each}
						</div>
					{/if}
				</Card.Content>
			</Card.Root>
		</div>
	</AsyncBoundary>
</div>
