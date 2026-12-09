<script lang="ts">
	import { page } from '$app/state';
	import { Kanban } from '@lucide/svelte';
	import KanbanWorkspace from '#lib/components/kanban/KanbanWorkspace.svelte';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import EmptyState from '#lib/components/shared/EmptyState.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { hasPermission } from '#lib/domain/rbac/rbac.policy.js';
	import { fetchAuthSession } from '#lib/remote/auth.remote.js';
	import {
		fetchKanbanAssignees,
		fetchKanbanBoardById,
		fetchKanbanBoards
	} from '#lib/remote/kanban.remote.js';
	import { fetchNotes } from '#lib/remote/notes.remote.js';
	import { fetchAllPageSummaries } from '#lib/remote/pages.remote.js';

	let boardId = $derived(decodeURIComponent(page.params.id ?? ''));
</script>

<svelte:head>
	<title>Kanban Board · Lolobase</title>
</svelte:head>

<AsyncBoundary>
	{@const session = await fetchAuthSession()}
	{@const boards = await fetchKanbanBoards()}
	{@const activeData = boardId ? await fetchKanbanBoardById(boardId) : null}
	{@const members = await fetchKanbanAssignees()}
	{@const pages = await fetchAllPageSummaries()}
	{@const notes = await fetchNotes()}

	{#if activeData}
		<KanbanWorkspace
			{boards}
			{activeData}
			{members}
			{pages}
			{notes}
			canWrite={hasPermission(session.role, 'tasks:write')}
		/>
	{:else}
		<EmptyState
			icon={Kanban}
			title="Kanban board not found"
			description="This board does not exist in the active workspace or was deleted."
		>
			{#snippet action()}
				<Button href="/_kanban" size="sm">Back to Kanban Boards</Button>
			{/snippet}
		</EmptyState>
	{/if}
</AsyncBoundary>
