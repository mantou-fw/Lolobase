<script lang="ts">
	import { page } from '$app/state';
	import { Lock } from '@lucide/svelte';
	import MarkdownEditor from '#lib/components/editor/MarkdownEditor.svelte';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import EmptyState from '#lib/components/shared/EmptyState.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import PageNotFoundPrompt from '#lib/components/wiki/PageNotFoundPrompt.svelte';
	import { normalizePagePath } from '#lib/domain/page/page-path.js';
	import { canAccessPage } from '#lib/domain/rbac/rbac.policy.js';
	import { fetchAuthSession } from '#lib/remote/auth.remote.js';
	import { fetchPageByPath } from '#lib/remote/pages.remote.js';
	import { fetchWorkspaceSettings } from '#lib/remote/settings.remote.js';

	let normalizedPath = $derived(normalizePagePath(page.params.path ?? ''));
</script>

<svelte:head>
	<title>Edit /{normalizedPath} · Lolobase</title>
</svelte:head>

<AsyncBoundary>
	{@const existing = await fetchPageByPath(normalizedPath)}
	{@const wsSettings = await fetchWorkspaceSettings()}
	{@const authSession = await fetchAuthSession()}
	{#if !existing}
		<PageNotFoundPrompt path={normalizedPath} />
	{:else if existing.isLocked}
		<EmptyState
			icon={Lock}
			title="Page is locked for editing"
			description="Unlock this page from the page actions menu before making changes."
		>
			{#snippet action()}
				<Button href={`/${existing.path}`} variant="outline">Back to Page</Button>
			{/snippet}
		</EmptyState>
	{:else}
		<MarkdownEditor
			mode="edit"
			initialPath={existing.path}
			initialTitle={existing.title}
			initialDescription={existing.description}
			initialIcon={existing.icon}
			initialContent={existing.content}
			initialTags={existing.tags}
			initialPublishState={existing.publishState}
			preferApproval={Boolean(
				(wsSettings.requireApprovalForEdits && !authSession.canApproveEdits) ||
					!canAccessPage(authSession.role, 'pages:write', existing.path)
			)}
		/>
	{/if}
</AsyncBoundary>
