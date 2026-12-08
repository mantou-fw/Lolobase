<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { ArrowRightLeft, Layers } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import EmptyState from '#lib/components/shared/EmptyState.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import PageNotFoundPrompt from '#lib/components/wiki/PageNotFoundPrompt.svelte';
	import PageViewer from '#lib/components/wiki/PageViewer.svelte';
	import { normalizePagePath, normalizeSegment } from '#lib/domain/page/page-path.js';
	import { fetchWorkspacePageByPath } from '#lib/remote/pages.remote.js';
	import {
		fetchActiveWorkspace,
		fetchWorkspaceBySlug,
		switchWorkspaceCommand
	} from '#lib/remote/workspaces.remote.js';

	let slug = $derived(normalizeSegment(page.params.workspace ?? ''));
	let pagePath = $derived(normalizePagePath(page.params.path ?? ''));

	async function activateWorkspace(targetSlug: string, name: string) {
		await switchWorkspaceCommand({ slug: targetSlug });
		toast.success(`Switched active workspace to ${name}`);
		await goto(`/${pagePath}`);
	}
</script>

<AsyncBoundary>
	{@const workspace = await fetchWorkspaceBySlug(slug)}
	{#if !workspace}
		<EmptyState
			icon={Layers}
			title={`Workspace "/w/${slug}" not found`}
			description="This workspace does not exist. Choose or create one from the Workspaces page."
		>
			{#snippet action()}
				<Button href="/_workspaces">Manage Workspaces</Button>
			{/snippet}
		</EmptyState>
	{:else}
		{@const active = await fetchActiveWorkspace()}
		{@const wikiPage = await fetchWorkspacePageByPath({
			workspaceSlug: workspace.slug,
			path: pagePath
		})}

		{#if active.slug !== workspace.slug}
			<div
				class="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-4 py-2.5 text-xs"
			>
				<span>
					Viewing <strong>{workspace.icon} {workspace.name}</strong>
					(<code class="font-mono">/w/{workspace.slug}/{pagePath}</code>)
				</span>
				<Button
					size="sm"
					variant="outline"
					class="h-7 gap-1.5 text-xs"
					onclick={() => activateWorkspace(workspace.slug, workspace.name)}
				>
					<ArrowRightLeft class="size-3.5" />
					Switch Here to Edit
				</Button>
			</div>
		{/if}

		{#if wikiPage}
			<PageViewer page={wikiPage} />
		{:else}
			<PageNotFoundPrompt path={pagePath || workspace.homePath} />
		{/if}
	{/if}
</AsyncBoundary>
