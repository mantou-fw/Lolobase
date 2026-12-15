<script lang="ts">
	import { page } from '$app/state';
	import {
		Sunrise,
		FilePlus2,
		FolderPlus,
		FolderTree,
		GitPullRequest,
		Home,
		Kanban,
		Network,
		PenTool,
		Search,
		StickyNote,
		Tags
	} from '@lucide/svelte';
	import CreateFolderDialog from '#lib/components/folder/CreateFolderDialog.svelte';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { ScrollArea } from '#lib/components/ui/scroll-area/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import WorkspaceSwitcher from '#lib/components/workspace/WorkspaceSwitcher.svelte';
	import { hasPermission } from '#lib/domain/rbac/rbac.policy.js';
	import { fetchPendingProposalCount } from '#lib/remote/approvals.remote.js';
	import { fetchAuthSession } from '#lib/remote/auth.remote.js';
	import { fetchSidebarTree } from '#lib/remote/pages.remote.js';
	import SidebarTreeNode from './SidebarTreeNode.svelte';

	interface Props {
		onNavigate?: () => void;
	}

	let { onNavigate }: Props = $props();

	let createFolderOpen = $state(false);
	let folderParentPath = $state('');

	const primaryLinks = [
		{ href: '/_work', label: 'Daily brief', icon: Sunrise },
		{ href: '/', label: 'Home', icon: Home },
		{ href: '/_notes', label: 'Notes', icon: StickyNote },
		{ href: '/_kanban', label: 'Kanban', icon: Kanban },
		{ href: '/_search', label: 'Search', icon: Search },
		{ href: '/_tags', label: 'Tags', icon: Tags },
		{ href: '/_graph', label: 'Knowledge Graph', icon: Network },
		{ href: '/_draw', label: 'Canvas / Excalidraw', icon: PenTool },
		{ href: '/_approvals', label: 'Approvals', icon: GitPullRequest, showPendingBadge: true }
	] as const;

	function isNavActive(href: string): boolean {
		const pathname = page.url.pathname;
		if (href === '/') return pathname === '/';
		return pathname === href || pathname.startsWith(`${href}/`);
	}

	function openCreateFolder(parentPath = '') {
		folderParentPath = parentPath;
		createFolderOpen = true;
	}
</script>

<aside class="flex h-full flex-col bg-sidebar text-sidebar-foreground">
	<AsyncBoundary compact>
		{@const session = await fetchAuthSession()}
		{@const canWritePages = hasPermission(session.role, 'pages:write')}
		{@const canManageFolders = hasPermission(session.role, 'folders:manage')}

		<div class="space-y-2 p-3">
			<WorkspaceSwitcher {onNavigate} />
			{#if canWritePages || canManageFolders}
				<div class="grid {canWritePages && canManageFolders ? 'grid-cols-[1fr_auto]' : 'grid-cols-1'} gap-1.5">
					{#if canWritePages}
						<Button href="/_new" class="justify-start gap-2" size="sm" onclick={onNavigate}>
							<FilePlus2 class="size-4 shrink-0" />
							<span>New Page</span>
						</Button>
					{/if}
					{#if canManageFolders}
						<Button
							type="button"
							variant="outline"
							size={canWritePages ? 'icon' : 'sm'}
							class={canWritePages ? 'size-8 shrink-0' : 'justify-start gap-2'}
							onclick={() => openCreateFolder('')}
							title="New Folder"
							aria-label="Create new folder"
						>
							<FolderPlus class="size-4 shrink-0" />
							{#if !canWritePages}
								<span>New Folder</span>
							{/if}
						</Button>
					{/if}
				</div>
			{/if}
		</div>

		<nav class="space-y-0.5 px-2" aria-label="Workspace navigation">
			{#each primaryLinks as item (item.href)}
				{@const Icon = item.icon}
				<a
					href={item.href}
					onclick={onNavigate}
					class="flex h-8 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors {isNavActive(
						item.href
					)
						? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
						: 'text-sidebar-foreground/75 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'}"
				>
					<span class="flex size-4 shrink-0 items-center justify-center">
						<Icon class="size-4" />
					</span>
					<span class="truncate">{item.label}</span>
					{#if 'showPendingBadge' in item && item.showPendingBadge}
						<AsyncBoundary compact>
							{@const count = await fetchPendingProposalCount()}
							{#if count > 0}
								<Badge variant="default" class="ml-auto h-5 px-1.5 text-[10px]">
									{count}
								</Badge>
							{/if}
							{#snippet pending()}{/snippet}
						</AsyncBoundary>
					{/if}
				</a>
			{/each}
		</nav>

		<Separator class="my-3" />

		<div class="flex items-center justify-between px-3.5 pb-1.5">
			<div
				class="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase"
			>
				<FolderTree class="size-3.5 shrink-0" />
				<span>Pages</span>
			</div>
			{#if canManageFolders}
				<button
					type="button"
					onclick={() => openCreateFolder('')}
					title="Create new folder"
					aria-label="Create new folder"
					class="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
				>
					<FolderPlus class="size-3.5" />
				</button>
			{/if}
		</div>
	</AsyncBoundary>

	<ScrollArea class="min-h-0 flex-1 px-2 pb-4">
		<AsyncBoundary compact>
			{@const nodes = await fetchSidebarTree()}
			{#if nodes.length === 0}
				<p class="px-2 py-4 text-xs text-muted-foreground">
					No pages or folders yet. Create your first page or folder above.
				</p>
			{:else}
				<div class="space-y-0.5">
					{#each nodes as node (node.path)}
						<SidebarTreeNode
							{node}
							{onNavigate}
							onCreateSubfolder={(parent) => openCreateFolder(parent)}
						/>
					{/each}
				</div>
			{/if}
		</AsyncBoundary>
	</ScrollArea>
</aside>

<CreateFolderDialog bind:open={createFolderOpen} parentPath={folderParentPath} />
