<script lang="ts">
	import { page } from '$app/state';
	import {
		ChevronDown,
		ChevronRight,
		FileText,
		Folder,
		FolderOpen,
		FolderPlus,
		Pin,
		Plus,
		Trash2
	} from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import type { TreeNode } from '#lib/domain/page/page.types.js';
	import { deleteFolderCommand } from '#lib/remote/folders.remote.js';
	import Self from './SidebarTreeNode.svelte';

	interface Props {
		node: TreeNode;
		depth?: number;
		onNavigate?: () => void;
		onCreateSubfolder?: (parentPath: string) => void;
	}

	let { node, depth = 0, onNavigate, onCreateSubfolder }: Props = $props();

	let activePath = $derived(page.url.pathname.replace(/^\/+|\/+$/g, ''));
	let isActive = $derived(node.kind === 'page' && activePath === node.path);
	let containsActive = $derived(
		node.children.length > 0 && activePath.startsWith(`${node.path}/`)
	);

	let isExpanded = $state(true);
	let isDeleting = $state(false);

	$effect(() => {
		if (containsActive) {
			isExpanded = true;
		}
	});

	function toggleExpand() {
		isExpanded = !isExpanded;
	}

	async function handleDeleteFolder() {
		isDeleting = true;
		try {
			await deleteFolderCommand({ path: node.path });
			toast.success(`Removed folder /${node.path}`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to delete folder');
		} finally {
			isDeleting = false;
		}
	}
</script>

<div class="select-none">
	<div
		class="group flex h-8 items-center gap-1.5 rounded-md pr-1.5 text-sm transition-colors {isActive
			? 'bg-accent font-medium text-accent-foreground'
			: 'text-sidebar-foreground/85 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'}"
		style:padding-left={`${depth * 14 + 6}px`}
	>
		<!-- Fixed-width chevron slot -->
		{#if node.children.length > 0 || node.kind === 'folder'}
			<button
				type="button"
				onclick={toggleExpand}
				class="flex size-4 shrink-0 items-center justify-center rounded hover:bg-muted"
				aria-label={isExpanded ? 'Collapse folder' : 'Expand folder'}
			>
				{#if isExpanded}
					<ChevronDown class="size-3.5 text-muted-foreground" />
				{:else}
					<ChevronRight class="size-3.5 text-muted-foreground" />
				{/if}
			</button>
		{:else}
			<span class="size-4 shrink-0"></span>
		{/if}

		<!-- Node link or folder button with fixed-width icon box for razor-straight alignment -->
		{#if node.kind === 'page'}
			<a
				href={`/${node.path}`}
				onclick={onNavigate}
				class="flex min-w-0 flex-1 items-center gap-2"
			>
				<span class="flex size-4 shrink-0 items-center justify-center text-sm leading-none">
					{#if node.icon}
						{node.icon}
					{:else}
						<FileText class="size-3.5 text-muted-foreground" />
					{/if}
				</span>
				<span class="truncate leading-snug">{node.label}</span>
				{#if node.publishState === 'draft'}
					<span
						class="ml-auto shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] font-medium leading-none text-muted-foreground"
					>
						Draft
					</span>
				{/if}
				{#if node.isPinned}
					<Pin class="ml-0.5 size-3 shrink-0 text-muted-foreground" />
				{/if}
			</a>
		{:else}
			<button
				type="button"
				onclick={toggleExpand}
				class="flex min-w-0 flex-1 items-center gap-2 text-left font-medium text-muted-foreground"
			>
				<span class="flex size-4 shrink-0 items-center justify-center text-sm leading-none">
					{#if node.icon}
						{node.icon}
					{:else if isExpanded}
						<FolderOpen class="size-3.5" />
					{:else}
						<Folder class="size-3.5" />
					{/if}
				</span>
				<span class="truncate leading-snug">{node.label}</span>
			</button>
		{/if}

		<!-- Hover action buttons -->
		<div class="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
			{#if node.kind === 'folder' && onCreateSubfolder}
				<button
					type="button"
					onclick={() => onCreateSubfolder?.(node.path)}
					title={`New subfolder inside ${node.path}`}
					aria-label={`New subfolder inside ${node.path}`}
					class="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
				>
					<FolderPlus class="size-3" />
				</button>
			{/if}

			<a
				href={`/_new?folder=${encodeURIComponent(node.path)}`}
				onclick={onNavigate}
				title={`New page inside ${node.path}`}
				aria-label={`New page inside ${node.path}`}
				class="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
			>
				<Plus class="size-3" />
			</a>

			{#if node.kind === 'folder' && node.children.length === 0}
				<button
					type="button"
					onclick={handleDeleteFolder}
					disabled={isDeleting}
					title={`Delete empty folder ${node.path}`}
					aria-label={`Delete empty folder ${node.path}`}
					class="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-destructive"
				>
					<Trash2 class="size-3" />
				</button>
			{/if}
		</div>
	</div>

	{#if isExpanded && node.children.length > 0}
		<div class="mt-0.5 space-y-0.5">
			{#each node.children as child (child.path)}
				<Self node={child} depth={depth + 1} {onNavigate} {onCreateSubfolder} />
			{/each}
		</div>
	{/if}
</div>
