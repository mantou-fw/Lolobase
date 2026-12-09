<script lang="ts">
	import { page } from '$app/state';
	import { ArrowLeft, PenTool } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import ExcalidrawCanvas from '#lib/components/drawing/ExcalidrawCanvas.svelte';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import EmptyState from '#lib/components/shared/EmptyState.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { fetchDrawingById, updateDrawingCommand } from '#lib/remote/drawings.remote.js';

	let drawingId = $derived(decodeURIComponent(page.params.id ?? ''));

	async function handleSave(payload: { title: string; description: string; sceneJson: string }) {
		try {
			await updateDrawingCommand({
				id: drawingId,
				title: payload.title,
				description: payload.description,
				sceneJson: payload.sceneJson
			});
			toast.success('Canvas saved to SurrealDB');
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to save canvas');
		}
	}
</script>

<svelte:head>
	<title>Edit Canvas · Lolobase</title>
</svelte:head>

<div class="space-y-4">
	<div class="flex items-center gap-3">
		<Button href="/_draw" variant="ghost" size="sm" class="gap-1.5">
			<ArrowLeft class="size-4" />
			All Canvases
		</Button>
	</div>

	<AsyncBoundary>
		{@const drawing = await fetchDrawingById(drawingId)}
		{#if !drawing}
			<EmptyState
				icon={PenTool}
				title="Drawing not found"
				description="This drawing may have been deleted or belongs to another workspace."
			>
				{#snippet action()}
					<Button href="/_draw">Back to Canvas Studio</Button>
				{/snippet}
			</EmptyState>
		{:else}
			<ExcalidrawCanvas
				drawingId={drawing.id}
				initialTitle={drawing.title}
				initialDescription={drawing.description}
				initialScene={drawing.scene}
				onSave={handleSave}
			/>
		{/if}
	</AsyncBoundary>
</div>
