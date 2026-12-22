<script lang="ts">
	import { goto } from '$app/navigation';
	import {
		Copy,
		Download,
		ExternalLink,
		FolderInput,
		GitPullRequest,
		History,
		Lock,
		MoreHorizontal,
		Pencil,
		Pin,
		PinOff,
		Trash2,
		Unlock
	} from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import type { PageDetail } from '#lib/domain/page/page.types.js';
	import { buildMarkdownDownloadName, encodePagePathForUrl } from '#lib/domain/page/page-markdown.js';
	import { canAccessPage, hasPermission } from '#lib/domain/rbac/rbac.policy.js';
	import { fetchAuthSession } from '#lib/remote/auth.remote.js';
	import { recordPageCopyCommand } from '#lib/remote/analytics.remote.js';
	import {
		deletePageCommand,
		fetchPageByPath,
		movePageCommand,
		togglePageLockCommand,
		togglePagePinCommand
	} from '#lib/remote/pages.remote.js';

	interface Props {
		page: PageDetail;
	}

	let { page }: Props = $props();

	let moveOpen = $state(false);
	let deleteOpen = $state(false);
	let targetPath = $state('');
	let isBusy = $state(false);
	let copiedMarkdown = $state(false);
	let rawMarkdownUrl = $derived(
		`/w/${encodeURIComponent(page.workspaceSlug)}/${encodePagePathForUrl(page.path)}.md`
	);

	function openMoveDialog() {
		targetPath = page.path;
		moveOpen = true;
	}

	async function handleTogglePin() {
		isBusy = true;
		const nextPinned = !page.isPinned;
		try {
			await togglePagePinCommand({ path: page.path, value: nextPinned });
			await fetchPageByPath(page.path).refresh();
			toast.success(nextPinned ? 'Pinned page to top' : 'Unpinned page');
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to update pin state');
		} finally {
			isBusy = false;
		}
	}

	async function handleToggleLock() {
		isBusy = true;
		const nextLocked = !page.isLocked;
		try {
			await togglePageLockCommand({ path: page.path, value: nextLocked });
			await fetchPageByPath(page.path).refresh();
			toast.success(nextLocked ? 'Locked page against edits' : 'Unlocked page for editing');
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to update lock state');
		} finally {
			isBusy = false;
		}
	}

	async function handleMoveSubmit(event: SubmitEvent) {
		event.preventDefault();
		isBusy = true;
		try {
			const moved = await movePageCommand({ fromPath: page.path, toPath: targetPath });
			moveOpen = false;
			toast.success(`Moved page to /${moved.path}`);
			await goto(`/${moved.path}`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to move page');
		} finally {
			isBusy = false;
		}
	}

	async function handleDeleteConfirm() {
		isBusy = true;
		try {
			await deletePageCommand({ path: page.path });
			deleteOpen = false;
			toast.success(`Deleted /${page.path}`);
			await goto('/');
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to delete page');
		} finally {
			isBusy = false;
		}
	}

	async function handleCopyMarkdown() {
		try {
			if (!navigator.clipboard?.writeText) {
				throw new Error('Clipboard is not available in this browser');
			}
			await navigator.clipboard.writeText(page.content);
			copiedMarkdown = true;
			toast.success('Copied page Markdown to clipboard');
			void recordPageCopyCommand({ pagePath: page.path }).catch(() => undefined);
			setTimeout(() => {
				copiedMarkdown = false;
			}, 1800);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to copy Markdown');
		}
	}

	function handleOpenRawMarkdown() {
		window.open(rawMarkdownUrl, '_blank', 'noopener,noreferrer');
	}

	function handleExportMarkdown() {
		const blob = new Blob([page.content], { type: 'text/markdown;charset=utf-8' });
		const url = URL.createObjectURL(blob);
		const anchor = document.createElement('a');
		anchor.href = url;
		anchor.download = buildMarkdownDownloadName(page.path);
		anchor.click();
		URL.revokeObjectURL(url);
	}
</script>

<AsyncBoundary compact>
	{@const session = await fetchAuthSession()}
	{@const canWrite = canAccessPage(session.role, 'pages:write', page.path)}
	{@const canManage = canAccessPage(session.role, 'pages:manage', page.path)}
	{@const canDelete = canAccessPage(session.role, 'pages:delete', page.path)}
	{@const canSuggest = hasPermission(session.role, 'approvals:submit')}

	<div class="flex shrink-0 flex-nowrap items-center gap-2">
		{#if !page.isLocked && canWrite}
			<Button href={`/_edit/${page.path}`} size="sm" class="gap-1.5">
				<Pencil class="size-3.5" />
				Edit
			</Button>
		{:else if !page.isLocked && canSuggest}
			<Button href={`/_edit/${page.path}`} variant="secondary" size="sm" class="gap-1.5">
				<GitPullRequest class="size-3.5" />
				Suggest Edit
			</Button>
		{/if}

		<Button href={`/_history/${page.path}`} variant="outline" size="sm" class="gap-1.5">
			<History class="size-3.5" />
			History ({page.versionCount})
		</Button>

		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Button {...props} variant="outline" size="icon" class="size-8" aria-label="Page actions">
						<MoreHorizontal class="size-4" />
					</Button>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content align="end" class="w-48">
				{#if canManage}
					<DropdownMenu.Item onclick={handleTogglePin} disabled={isBusy}>
						{#if page.isPinned}
							<PinOff class="mr-2 size-4" />
							Unpin page
						{:else}
							<Pin class="mr-2 size-4" />
							Pin to top
						{/if}
					</DropdownMenu.Item>
					<DropdownMenu.Item onclick={handleToggleLock} disabled={isBusy}>
						{#if page.isLocked}
							<Unlock class="mr-2 size-4" />
							Unlock editing
						{:else}
							<Lock class="mr-2 size-4" />
							Lock editing
						{/if}
					</DropdownMenu.Item>
					<DropdownMenu.Item onclick={openMoveDialog} disabled={isBusy || page.isLocked}>
						<FolderInput class="mr-2 size-4" />
						Move / Rename path
					</DropdownMenu.Item>
				{/if}

				<DropdownMenu.Item onclick={handleCopyMarkdown}>
					{#if copiedMarkdown}
						<Copy class="mr-2 size-4 text-emerald-600" />
						Markdown copied
					{:else}
						<Copy class="mr-2 size-4" />
						Copy as Markdown
					{/if}
				</DropdownMenu.Item>
				<DropdownMenu.Item onclick={handleOpenRawMarkdown}>
					<ExternalLink class="mr-2 size-4" />
					Open raw .md
				</DropdownMenu.Item>

				<DropdownMenu.Item onclick={handleExportMarkdown}>
					<Download class="mr-2 size-4" />
					Export Markdown
				</DropdownMenu.Item>

				{#if canDelete}
					<DropdownMenu.Separator />
					<DropdownMenu.Item
						onclick={() => (deleteOpen = true)}
						disabled={isBusy || page.isLocked}
						class="text-destructive focus:text-destructive"
					>
						<Trash2 class="mr-2 size-4" />
						Delete page
					</DropdownMenu.Item>
				{/if}
			</DropdownMenu.Content>
		</DropdownMenu.Root>
	</div>

	{#snippet pending()}
		<div class="h-8 w-44"></div>
	{/snippet}
</AsyncBoundary>

<Dialog.Root bind:open={moveOpen}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>Move / Rename Page Path</Dialog.Title>
			<Dialog.Description>
				Change the hierarchical path for this page. A new version entry will be recorded.
			</Dialog.Description>
		</Dialog.Header>
		<form onsubmit={handleMoveSubmit} class="space-y-4">
			<div class="space-y-2">
				<Label for="move-path-input">New Path</Label>
				<Input
					id="move-path-input"
					bind:value={targetPath}
					placeholder="guides/my-page"
					required
				/>
			</div>
			<Dialog.Footer>
				<Button type="button" variant="outline" onclick={() => (moveOpen = false)}>Cancel</Button>
				<Button type="submit" disabled={isBusy}>Move Page</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>

<AlertDialog.Root bind:open={deleteOpen}>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>Delete "{page.title}"?</AlertDialog.Title>
			<AlertDialog.Description>
				This permanently deletes <code class="font-mono">/{page.path}</code> and its version history.
			</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
			<AlertDialog.Action
				onclick={handleDeleteConfirm}
				class="bg-destructive text-destructive-foreground hover:bg-destructive/90"
			>
				Delete Page
			</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
