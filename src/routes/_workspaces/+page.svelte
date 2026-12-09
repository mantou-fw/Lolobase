<script lang="ts">
	import { Layers, Plus } from '@lucide/svelte';
	import AdminSettingsNav from '#lib/components/layout/AdminSettingsNav.svelte';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import CreateWorkspaceDialog from '#lib/components/workspace/CreateWorkspaceDialog.svelte';
	import WorkspaceCard from '#lib/components/workspace/WorkspaceCard.svelte';
	import { fetchActiveWorkspace, fetchWorkspaces } from '#lib/remote/workspaces.remote.js';

	let createOpen = $state(false);
</script>

<svelte:head>
	<title>Workspaces · Lolobase</title>
</svelte:head>

<div class="space-y-6">
	<AdminSettingsNav />

	<div class="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
		<div class="space-y-1">
			<h1 class="flex items-center gap-2 text-2xl font-bold tracking-tight">
				<Layers class="size-6 text-muted-foreground" />
				Workspaces
			</h1>
			<p class="text-sm text-muted-foreground">
				Organize completely separate local knowledge bases inside one embedded SurrealDB database
			</p>
		</div>

		<Button size="sm" class="gap-1.5" onclick={() => (createOpen = true)}>
			<Plus class="size-4" />
			New Workspace
		</Button>
	</div>

	<AsyncBoundary>
		{@const active = await fetchActiveWorkspace()}
		{@const workspaces = await fetchWorkspaces()}

		<div class="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
			{#each workspaces as workspace (workspace.id)}
				<WorkspaceCard {workspace} isActive={workspace.slug === active.slug} />
			{/each}
		</div>
	</AsyncBoundary>
</div>

<CreateWorkspaceDialog bind:open={createOpen} />
