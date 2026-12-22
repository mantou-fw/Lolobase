<script lang="ts">
	import {
		ChartColumn,
		Copy,
		LifeBuoy,
		RefreshCw,
		SearchX,
		Wrench
	} from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import AdminSettingsNav from '#lib/components/layout/AdminSettingsNav.svelte';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import {
		fetchAnalyticsSummary,
		fetchReaderEscalations,
		reindexDocsCommand
	} from '#lib/remote/analytics.remote.js';

	interface ReindexReport {
		pagesIndexed: number;
		pagesSkipped: number;
		chunksInserted: number;
		chunksDeleted: number;
	}

	let reindexing = $state(false);
	let reindexReport = $state<ReindexReport | null>(null);
	let reindexError = $state('');

	async function handleReindex() {
		if (reindexing) return;
		reindexing = true;
		reindexReport = null;
		reindexError = '';
		try {
			const report = await reindexDocsCommand({});
			reindexReport = report as ReindexReport;
			toast.success(
				`Reindexed ${report.pagesIndexed} page(s) (${report.chunksInserted} chunks)`
			);
			await fetchAnalyticsSummary().refresh();
		} catch (err) {
			reindexError = err instanceof Error ? err.message : 'Unable to reindex docs';
		} finally {
			reindexing = false;
		}
	}

	function shortDate(value: string): string {
		return value ? value.slice(0, 10) : '-';
	}
</script>

<svelte:head>
	<title>Docs Analytics · Wiki KB</title>
</svelte:head>

<div class="space-y-6">
	<AdminSettingsNav />

	<div class="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
		<div class="space-y-1">
			<h1 class="flex items-center gap-2 text-2xl font-bold tracking-tight">
				<ChartColumn class="size-6 text-muted-foreground" />
				Docs Analytics
			</h1>
			<p class="text-sm text-muted-foreground">
				Workspace-scoped search gaps, Markdown copies, MCP tool usage, and Reader Assistant
				handoffs
			</p>
		</div>
		<Button
			type="button"
			variant="outline"
			size="sm"
			class="gap-1.5"
			disabled={reindexing}
			onclick={handleReindex}
		>
			<RefreshCw class="size-3.5 {reindexing ? 'animate-spin' : ''}" />
			{reindexing ? 'Reindexing...' : 'Reindex public docs'}
		</Button>
	</div>

	{#if reindexError}
		<p class="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
			{reindexError}
		</p>
	{/if}
	{#if reindexReport}
		<p class="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground" role="status">
			Reindex complete: {reindexReport.pagesIndexed} page(s) updated, {reindexReport.pagesSkipped}
			unchanged, {reindexReport.chunksInserted} chunk(s) inserted, {reindexReport.chunksDeleted}
			removed.
		</p>
	{/if}

	<AsyncBoundary>
		{@const summary = await fetchAnalyticsSummary()}
		{@const escalations = await fetchReaderEscalations()}

		<div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
			<Card.Root>
				<Card.Content class="p-4">
					<div class="flex items-center justify-between text-xs text-muted-foreground">
						<span>Copy as Markdown</span>
						<Copy class="size-3.5" />
					</div>
					<p class="mt-1 text-2xl font-bold">{summary.copyMarkdown.total}</p>
				</Card.Content>
			</Card.Root>
			<Card.Root>
				<Card.Content class="p-4">
					<div class="flex items-center justify-between text-xs text-muted-foreground">
						<span>MCP tool calls</span>
						<Wrench class="size-3.5" />
					</div>
					<p class="mt-1 text-2xl font-bold">{summary.mcpTools.total}</p>
					<p class="text-xs text-muted-foreground">{summary.mcpTools.errorCount} error(s)</p>
				</Card.Content>
			</Card.Root>
			<Card.Root>
				<Card.Content class="p-4">
					<div class="flex items-center justify-between text-xs text-muted-foreground">
						<span>Zero-result queries</span>
						<SearchX class="size-3.5" />
					</div>
					<p class="mt-1 text-2xl font-bold">{summary.zeroResultQueriesTotal}</p>
					<p class="text-xs text-muted-foreground">unique normalized queries (top 10 shown)</p>
				</Card.Content>
			</Card.Root>
			<Card.Root>
				<Card.Content class="p-4">
					<div class="flex items-center justify-between text-xs text-muted-foreground">
						<span>Reader handoffs</span>
						<LifeBuoy class="size-3.5" />
					</div>
					<p class="mt-1 text-2xl font-bold">{summary.readerEscalationsTotal}</p>
					<p class="text-xs text-muted-foreground">total handoffs (latest 50 shown)</p>
				</Card.Content>
			</Card.Root>
		</div>

		<div class="grid gap-6 lg:grid-cols-2">
			<Card.Root>
				<Card.Header>
					<Card.Title>Top Zero-Result Queries</Card.Title>
					<Card.Description>Top 10 normalized searches that returned no matches.</Card.Description>
				</Card.Header>
				<Card.Content>
					{#if summary.zeroResultQueries.length === 0}
						<p class="text-sm text-muted-foreground">No zero-result searches recorded yet.</p>
					{:else}
						<ul class="divide-y divide-border text-sm">
							{#each summary.zeroResultQueries as item (item.query)}
								<li class="flex items-center justify-between gap-3 py-2">
									<span class="min-w-0 truncate font-mono text-xs">{item.query}</span>
									<span class="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
										<span>{item.count}×</span>
										<span>{shortDate(item.lastSeen)}</span>
									</span>
								</li>
							{/each}
						</ul>
					{/if}
				</Card.Content>
			</Card.Root>

			<Card.Root>
				<Card.Header>
					<Card.Title>Copy Markdown — Top Pages</Card.Title>
					<Card.Description>Total successful copies: {summary.copyMarkdown.total}</Card.Description>
				</Card.Header>
				<Card.Content>
					{#if summary.copyMarkdown.topPages.length === 0}
						<p class="text-sm text-muted-foreground">No Copy as Markdown events recorded yet.</p>
					{:else}
						<ul class="divide-y divide-border text-sm">
							{#each summary.copyMarkdown.topPages as item (item.pagePath)}
								<li class="flex items-center justify-between gap-3 py-2">
									<span class="min-w-0 truncate font-mono text-xs">/{item.pagePath}</span>
									<span class="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
										<span>{item.count}×</span>
										<span>{shortDate(item.lastSeen)}</span>
									</span>
								</li>
							{/each}
						</ul>
					{/if}
				</Card.Content>
			</Card.Root>
		</div>

		<Card.Root>
			<Card.Header>
				<Card.Title>MCP Tool Calls</Card.Title>
				<Card.Description>
					Calls recorded by tool name; {summary.mcpTools.errorCount} failed of
					{summary.mcpTools.total}.
				</Card.Description>
			</Card.Header>
			<Card.Content>
				{#if summary.mcpTools.tools.length === 0}
					<p class="text-sm text-muted-foreground">No MCP tool calls recorded yet.</p>
				{:else}
					<div class="overflow-x-auto">
						<table class="w-full text-left text-sm">
							<thead class="text-xs text-muted-foreground uppercase">
								<tr class="border-b border-border">
									<th class="py-2 pr-3 font-medium">Tool</th>
									<th class="py-2 pr-3 font-medium">Calls</th>
									<th class="py-2 pr-3 font-medium">Errors</th>
									<th class="py-2 font-medium">Last seen</th>
								</tr>
							</thead>
							<tbody class="divide-y divide-border">
								{#each summary.mcpTools.tools as tool (tool.toolName)}
									<tr>
										<td class="py-2 pr-3 font-mono text-xs">{tool.toolName}</td>
										<td class="py-2 pr-3">{tool.count}</td>
										<td class="py-2 pr-3">{tool.errorCount}</td>
										<td class="py-2 text-xs text-muted-foreground">
											{shortDate(tool.lastSeen)}
										</td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				{/if}
			</Card.Content>
		</Card.Root>

		<Card.Root>
			<Card.Header>
				<Card.Title>Reader Assistant Handoffs</Card.Title>
				<Card.Description>
					Unanswered public questions handed off to the team (latest 50 of
					{summary.readerEscalationsTotal}).
				</Card.Description>
			</Card.Header>
			<Card.Content>
				{#if escalations.length === 0}
					<p class="text-sm text-muted-foreground">No Reader Assistant handoffs recorded yet.</p>
				{:else}
					<div class="overflow-x-auto">
						<table class="w-full text-left text-sm">
							<thead class="text-xs text-muted-foreground uppercase">
								<tr class="border-b border-border">
									<th class="py-2 pr-3 font-medium">Question</th>
									<th class="py-2 pr-3 font-medium">Page</th>
									<th class="py-2 pr-3 font-medium">Contact</th>
									<th class="py-2 font-medium">Created</th>
								</tr>
							</thead>
							<tbody class="divide-y divide-border">
								{#each escalations as item (item.id)}
									<tr>
										<td class="max-w-md py-2 pr-3">
											<span class="line-clamp-2">{item.question}</span>
											<span class="block font-mono text-[10px] text-muted-foreground">
												{item.id}
											</span>
										</td>
										<td class="py-2 pr-3 font-mono text-xs">
											{item.pagePath ? `/${item.pagePath}` : '-'}
										</td>
										<td class="py-2 pr-3 text-xs">{item.contact || '-'}</td>
										<td class="py-2 text-xs text-muted-foreground">
											{shortDate(item.createdAt)}
										</td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				{/if}
			</Card.Content>
		</Card.Root>
	</AsyncBoundary>
</div>
