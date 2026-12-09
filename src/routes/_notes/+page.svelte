<script lang="ts">
	import { StickyNote } from '@lucide/svelte';
	import NotesWorkspace from '#lib/components/notes/NotesWorkspace.svelte';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import { hasPermission } from '#lib/domain/rbac/rbac.policy.js';
	import { fetchAuthSession } from '#lib/remote/auth.remote.js';
	import { fetchNotes } from '#lib/remote/notes.remote.js';
	import { fetchAllPageSummaries } from '#lib/remote/pages.remote.js';
</script>

<svelte:head>
	<title>Notes · Lolobase</title>
</svelte:head>

<div class="space-y-4">
	<div class="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
		<div class="space-y-0.5">
			<h1 class="flex items-center gap-2 text-2xl font-bold tracking-tight">
				<StickyNote class="size-6 shrink-0 text-amber-500" />
				<span>Notes &amp; Daily Scratchpad</span>
			</h1>
			<p class="text-sm text-muted-foreground">
				Capture Markdown notes &amp; interactive checklists, link Wiki pages, or push action items straight to Kanban
			</p>
		</div>
	</div>

	<AsyncBoundary>
		{@const session = await fetchAuthSession()}
		{@const notes = await fetchNotes()}
		{@const pages = await fetchAllPageSummaries()}

		<NotesWorkspace
			{notes}
			{pages}
			canWriteNotes={hasPermission(session.role, 'notes:write')}
			canWritePages={hasPermission(session.role, 'pages:write')}
			canWriteTasks={hasPermission(session.role, 'tasks:write')}
		/>
	</AsyncBoundary>
</div>
