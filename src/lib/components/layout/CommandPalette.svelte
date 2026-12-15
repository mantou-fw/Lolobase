<script lang="ts">
	import { goto } from '$app/navigation';
	import {
		Sunrise,
		CalendarDays,
		CheckSquare,
		FilePlus2,
		FileText,
		GitPullRequest,
		Home,
		Image,
		Kanban,
		KeyRound,
		Layers,
		Network,
		PenTool,
		Search,
		Settings,
		ShieldCheck,
		StickyNote,
		Tags
	} from '@lucide/svelte';
	import HighlightedText from '#lib/components/search/HighlightedText.svelte';
	import * as Command from '#lib/components/ui/command/index.js';
	import type { UnifiedSearchResult } from '#lib/domain/search/unified-search.types.js';
	import { searchWorkspaceAll } from '#lib/remote/search.remote.js';

	interface Props {
		open: boolean;
	}

	let { open = $bindable(false) }: Props = $props();

	let searchTerm = $state('');
	let results = $state<UnifiedSearchResult[]>([]);
	let isLoading = $state(false);

	let pageResults = $derived(results.filter((r) => r.kind === 'page'));
	let noteResults = $derived(results.filter((r) => r.kind === 'note'));
	let taskResults = $derived(results.filter((r) => r.kind === 'task'));

	$effect(() => {
		if (!open) return;
		const term = searchTerm;
		let cancelled = false;
		isLoading = true;

		const timer = setTimeout(async () => {
			try {
				const found = await searchWorkspaceAll({
					query: term,
					scope: 'all',
					tags: [],
					publishState: 'all',
					limit: 18
				});
				if (!cancelled) results = found;
			} catch {
				if (!cancelled) results = [];
			} finally {
				if (!cancelled) isLoading = false;
			}
		}, 120);

		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	});

	function handleGlobalKeydown(event: KeyboardEvent) {
		if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
			event.preventDefault();
			open = !open;
		}
	}

	function navigateTo(href: string) {
		open = false;
		searchTerm = '';
		goto(href);
	}
</script>

<svelte:window onkeydown={handleGlobalKeydown} />

<Command.Dialog bind:open shouldFilter={false}>
	<Command.Input bind:value={searchTerm} placeholder="Search pages, notes, tasks, or tags..." />
	<Command.List>
		{#if isLoading && results.length === 0}
			<div class="py-6 text-center text-sm text-muted-foreground">Searching workspace...</div>
		{:else if results.length === 0}
			<Command.Empty>No matching pages, notes, or tasks found.</Command.Empty>
		{:else}
			{#if pageResults.length > 0}
				<Command.Group heading="Pages">
					{#each pageResults as item (item.id)}
						<Command.Item value={`page-${item.id}`} onSelect={() => navigateTo(item.href)}>
							<FileText class="mr-2 size-4 shrink-0 text-muted-foreground" />
							<div class="flex min-w-0 flex-1 flex-col">
								<span class="truncate font-medium">
									<HighlightedText text={item.title} terms={item.matchedTerms ?? []} />
								</span>
								<span class="truncate text-xs text-muted-foreground">
									<HighlightedText text={item.subtitle} terms={item.matchedTerms ?? []} />
								</span>
							</div>
							{#if item.matchType === 'fuzzy'}
								<span class="ml-2 shrink-0 rounded border border-border px-1 text-[10px] text-muted-foreground">
									Fuzzy
								</span>
							{/if}
						</Command.Item>
					{/each}
				</Command.Group>
			{/if}

			{#if noteResults.length > 0}
				<Command.Group heading="Notes">
					{#each noteResults as item (item.id)}
						<Command.Item value={`note-${item.id}`} onSelect={() => navigateTo(item.href)}>
							<StickyNote class="mr-2 size-4 shrink-0 text-amber-500" />
							<div class="flex min-w-0 flex-1 flex-col">
								<span class="truncate font-medium">
									<HighlightedText text={item.title} terms={item.matchedTerms ?? []} />
								</span>
								<span class="truncate text-xs text-muted-foreground">{item.subtitle}</span>
							</div>
							{#if item.badge}
								<span class="ml-2 shrink-0 rounded border border-border px-1 text-[10px] text-muted-foreground">
									{item.badge}
								</span>
							{/if}
						</Command.Item>
					{/each}
				</Command.Group>
			{/if}

			{#if taskResults.length > 0}
				<Command.Group heading="Kanban Tasks">
					{#each taskResults as item (item.id)}
						<Command.Item value={`task-${item.id}`} onSelect={() => navigateTo(item.href)}>
							<CheckSquare class="mr-2 size-4 shrink-0 text-sky-500" />
							<div class="flex min-w-0 flex-1 flex-col">
								<span class="truncate font-medium">
									<HighlightedText text={item.title} terms={item.matchedTerms ?? []} />
								</span>
								<span class="truncate text-xs text-muted-foreground">{item.subtitle}</span>
							</div>
							{#if item.secondaryBadge}
								<span class="ml-2 shrink-0 rounded border border-border px-1 text-[10px] uppercase text-muted-foreground">
									{item.secondaryBadge}
								</span>
							{/if}
						</Command.Item>
					{/each}
				</Command.Group>
			{/if}
		{/if}

		<Command.Separator />

		<Command.Group heading="Quick Actions">
			<Command.Item value="action-brief" onSelect={() => navigateTo('/_work')}>
				<Sunrise class="mr-2 size-4" />
				<span>Daily brief and workspace answers</span>
			</Command.Item>
			<Command.Item value="action-notes" onSelect={() => navigateTo('/_notes')}>
				<StickyNote class="mr-2 size-4" />
				<span>Open Notes</span>
			</Command.Item>
			<Command.Item value="action-daily-note" onSelect={() => navigateTo('/_notes?daily=1')}>
				<CalendarDays class="mr-2 size-4" />
				<span>Open Today's Daily Note</span>
			</Command.Item>
			<Command.Item value="action-kanban" onSelect={() => navigateTo('/_kanban')}>
				<Kanban class="mr-2 size-4" />
				<span>Open Kanban Boards</span>
			</Command.Item>
			<Command.Item value="action-new" onSelect={() => navigateTo('/_new')}>
				<FilePlus2 class="mr-2 size-4" />
				<span>Create New Wiki Page</span>
			</Command.Item>
			<Command.Item value="action-home" onSelect={() => navigateTo('/')}>
				<Home class="mr-2 size-4" />
				<span>Go to Home</span>
			</Command.Item>
			<Command.Item value="action-search" onSelect={() => navigateTo('/_search')}>
				<Search class="mr-2 size-4" />
				<span>Advanced Search</span>
			</Command.Item>
			<Command.Item value="action-tags" onSelect={() => navigateTo('/_tags')}>
				<Tags class="mr-2 size-4" />
				<span>Browse Tags</span>
			</Command.Item>
			<Command.Item value="action-graph" onSelect={() => navigateTo('/_graph')}>
				<Network class="mr-2 size-4" />
				<span>Knowledge Graph</span>
			</Command.Item>
			<Command.Item value="action-draw" onSelect={() => navigateTo('/_draw')}>
				<PenTool class="mr-2 size-4" />
				<span>Canvas &amp; Excalidraw Studio</span>
			</Command.Item>
			<Command.Item value="action-approvals" onSelect={() => navigateTo('/_approvals')}>
				<GitPullRequest class="mr-2 size-4" />
				<span>Pending Approvals</span>
			</Command.Item>
			<Command.Item value="action-assets" onSelect={() => navigateTo('/_assets')}>
				<Image class="mr-2 size-4" />
				<span>Local Assets</span>
			</Command.Item>
			<Command.Item value="action-workspaces" onSelect={() => navigateTo('/_workspaces')}>
				<Layers class="mr-2 size-4" />
				<span>Manage Workspaces</span>
			</Command.Item>
			<Command.Item value="action-auth" onSelect={() => navigateTo('/_auth')}>
				<ShieldCheck class="mr-2 size-4" />
				<span>Account &amp; Auth</span>
			</Command.Item>
			<Command.Item value="action-tokens" onSelect={() => navigateTo('/_tokens')}>
				<KeyRound class="mr-2 size-4" />
				<span>MCP &amp; Access Tokens</span>
			</Command.Item>
			<Command.Item value="action-rbac" onSelect={() => navigateTo('/_rbac')}>
				<ShieldCheck class="mr-2 size-4" />
				<span>RBAC &amp; Access Control</span>
			</Command.Item>
			<Command.Item value="action-settings" onSelect={() => navigateTo('/_settings')}>
				<Settings class="mr-2 size-4" />
				<span>Workspace Settings</span>
			</Command.Item>
		</Command.Group>
	</Command.List>
</Command.Dialog>
