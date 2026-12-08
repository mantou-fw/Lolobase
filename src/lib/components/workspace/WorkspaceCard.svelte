<script lang="ts">
	import { goto } from '$app/navigation';
	import {
		ArrowRightLeft,
		ExternalLink,
		FileText,
		Image,
		Pencil,
		Trash2
	} from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import type { WorkspaceWithCounts } from '#lib/domain/workspace/workspace.types.js';
	import {
		deleteWorkspaceCommand,
		switchWorkspaceCommand,
		updateWorkspaceCommand
	} from '#lib/remote/workspaces.remote.js';

	interface Props {
		workspace: WorkspaceWithCounts;
		isActive: boolean;
	}

	let { workspace, isActive }: Props = $props();

	let editOpen = $state(false);
	let deleteOpen = $state(false);
	let editName = $state('');
	let editDescription = $state('');
	let editIcon = $state('');
	let editHomePath = $state('home');
	let isBusy = $state(false);

	function openEdit() {
		editName = workspace.name;
		editDescription = workspace.description;
		editIcon = workspace.icon;
		editHomePath = workspace.homePath;
		editOpen = true;
	}

	async function handleSwitch() {
		isBusy = true;
		try {
			await switchWorkspaceCommand({ slug: workspace.slug });
			toast.success(`Switched to ${workspace.name}`);
			await goto('/');
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to switch workspace');
		} finally {
			isBusy = false;
		}
	}

	async function handleUpdate(event: SubmitEvent) {
		event.preventDefault();
		isBusy = true;
		try {
			await updateWorkspaceCommand({
				slug: workspace.slug,
				name: editName.trim(),
				description: editDescription.trim(),
				icon: editIcon.trim() || '📚',
				homePath: editHomePath.trim() || 'home',
				showDraftsInSidebar: workspace.showDraftsInSidebar,
				requireApprovalForEdits: workspace.requireApprovalForEdits
			});
			editOpen = false;
			toast.success(`Updated "${editName.trim()}"`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to update workspace');
		} finally {
			isBusy = false;
		}
	}

	async function handleDelete() {
		isBusy = true;
		try {
			await deleteWorkspaceCommand({ slug: workspace.slug });
			deleteOpen = false;
			toast.success(`Deleted workspace "${workspace.name}"`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to delete workspace');
		} finally {
			isBusy = false;
		}
	}
</script>

<Card.Root class={isActive ? 'border-primary/60 ring-1 ring-primary/20' : ''}>
	<Card.Header class="pb-3">
		<div class="flex items-start justify-between gap-2">
			<div class="flex min-w-0 items-center gap-2.5">
				<span class="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-xl">
					{workspace.icon}
				</span>
				<div class="min-w-0">
					<Card.Title class="flex flex-wrap items-center gap-1.5 text-base">
						<span class="truncate">{workspace.name}</span>
						{#if isActive}
							<Badge variant="default" class="text-[10px]">Active</Badge>
						{/if}
						{#if workspace.isDefault}
							<Badge variant="secondary" class="text-[10px]">Default</Badge>
						{/if}
					</Card.Title>
					<Card.Description class="font-mono text-xs">/w/{workspace.slug}</Card.Description>
				</div>
			</div>
		</div>
	</Card.Header>

	<Card.Content class="space-y-4">
		<p class="min-h-10 text-sm text-muted-foreground">
			{workspace.description || 'Isolated local knowledge base workspace.'}
		</p>

		<div class="flex items-center gap-4 text-xs text-muted-foreground">
			<span class="flex items-center gap-1">
				<FileText class="size-3.5" />
				{workspace.pageCount} {workspace.pageCount === 1 ? 'page' : 'pages'}
			</span>
			<span class="flex items-center gap-1">
				<Image class="size-3.5" />
				{workspace.assetCount} {workspace.assetCount === 1 ? 'asset' : 'assets'}
			</span>
		</div>

		<div class="flex flex-wrap items-center gap-2 border-t border-border pt-3">
			{#if !isActive}
				<Button size="sm" variant="default" class="h-8 gap-1.5 text-xs" onclick={handleSwitch} disabled={isBusy}>
					<ArrowRightLeft class="size-3.5" />
					Switch
				</Button>
			{/if}
			<Button href={`/w/${workspace.slug}`} size="sm" variant="outline" class="h-8 gap-1.5 text-xs">
				<ExternalLink class="size-3.5" />
				Open URL
			</Button>
			<Button size="sm" variant="ghost" class="h-8 gap-1 text-xs" onclick={openEdit} disabled={isBusy}>
				<Pencil class="size-3.5" />
				Edit
			</Button>
			{#if !workspace.isDefault}
				<Button
					size="sm"
					variant="ghost"
					class="ml-auto h-8 px-2 text-xs text-destructive hover:text-destructive"
					onclick={() => (deleteOpen = true)}
					disabled={isBusy}
					aria-label={`Delete workspace ${workspace.name}`}
				>
					<Trash2 class="size-3.5" />
				</Button>
			{/if}
		</div>
	</Card.Content>
</Card.Root>

<Dialog.Root bind:open={editOpen}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>Edit Workspace</Dialog.Title>
			<Dialog.Description>Update metadata for /w/{workspace.slug}</Dialog.Description>
		</Dialog.Header>
		<form onsubmit={handleUpdate} class="space-y-4">
			<div class="space-y-1.5">
				<Label for={`edit-name-${workspace.slug}`}>Name</Label>
				<Input id={`edit-name-${workspace.slug}`} bind:value={editName} required />
			</div>
			<div class="space-y-1.5">
				<Label for={`edit-desc-${workspace.slug}`}>Description</Label>
				<Input id={`edit-desc-${workspace.slug}`} bind:value={editDescription} />
			</div>
			<div class="grid grid-cols-2 gap-3">
				<div class="space-y-1.5">
					<Label for={`edit-icon-${workspace.slug}`}>Icon</Label>
					<Input id={`edit-icon-${workspace.slug}`} bind:value={editIcon} />
				</div>
				<div class="space-y-1.5">
					<Label for={`edit-home-${workspace.slug}`}>Home Path</Label>
					<Input id={`edit-home-${workspace.slug}`} bind:value={editHomePath} class="font-mono text-xs" required />
				</div>
			</div>
			<Dialog.Footer>
				<Button type="button" variant="outline" onclick={() => (editOpen = false)}>Cancel</Button>
				<Button type="submit" disabled={isBusy}>Save Changes</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>

<AlertDialog.Root bind:open={deleteOpen}>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>Delete workspace "{workspace.name}"?</AlertDialog.Title>
			<AlertDialog.Description>
				This permanently deletes all {workspace.pageCount} page(s), version history, links, and {workspace.assetCount} asset(s) inside <code class="font-mono">/w/{workspace.slug}</code>.
			</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
			<AlertDialog.Action
				onclick={handleDelete}
				class="bg-destructive text-destructive-foreground hover:bg-destructive/90"
			>
				Delete Workspace
			</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
