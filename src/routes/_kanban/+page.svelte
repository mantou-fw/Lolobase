<script lang="ts">
	import KanbanWorkspace from '#lib/components/kanban/KanbanWorkspace.svelte';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import { hasPermission } from '#lib/domain/rbac/rbac.policy.js';
	import { fetchAuthSession } from '#lib/remote/auth.remote.js';
	import {
		fetchKanbanAssignees,
		fetchKanbanBoardById,
		fetchKanbanBoards
	} from '#lib/remote/kanban.remote.js';
	import { fetchNotes } from '#lib/remote/notes.remote.js';
	import { fetchAllPageSummaries } from '#lib/remote/pages.remote.js';
</script>

<svelte:head>
	<title>Kanban · Lolobase</title>
</svelte:head>

<AsyncBoundary>
	{@const session = await fetchAuthSession()}
	{@const boards = await fetchKanbanBoards()}
	{@const defaultBoard = boards[0]}
	{@const activeData = defaultBoard ? await fetchKanbanBoardById(defaultBoard.id) : null}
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
	{/if}
</AsyncBoundary>
