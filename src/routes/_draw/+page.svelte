<script lang="ts">
	import { goto } from '$app/navigation';
	import { Clock, Copy, PenTool, Plus, Trash2, Upload } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import EmptyState from '#lib/components/shared/EmptyState.svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { formatRelativeDate } from '#lib/domain/format.js';
	import {
		createDrawingCommand,
		deleteDrawingCommand,
		fetchDrawings
	} from '#lib/remote/drawings.remote.js';

	let createOpen = $state(false);
	let newTitle = $state('');
	let newDesc = $state('');
	let isBusy = $state(false);
	let importFileInput = $state<HTMLInputElement | null>(null);

	async function handleCreate(event: SubmitEvent) {
		event.preventDefault();
		if (!newTitle.trim()) return;
		isBusy = true;
		try {
			const created = await createDrawingCommand({
				title: newTitle.trim(),
				description: newDesc.trim(),
				sceneJson: ''
			});
			createOpen = false;
			newTitle = '';
			newDesc = '';
			toast.success(`Created "${created.title}"`);
			await goto(`/_draw/${encodeURIComponent(created.id)}`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to create drawing');
		} finally {
			isBusy = false;
		}
	}

	async function handleImportFile(files: FileList | null) {
		const file = files?.[0];
		if (!file) return;
		isBusy = true;
		try {
			const sceneJson = await file.text();
			const baseTitle = file.name.replace(/\.(excalidraw|json)$/i, '') || 'Imported Excalidraw';
			const created = await createDrawingCommand({
				title: baseTitle,
				description: `Imported from ${file.name}`,
				sceneJson
			});
			toast.success(`Imported "${created.title}"`);
			await goto(`/_draw/${encodeURIComponent(created.id)}`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to import file');
		} finally {
			isBusy = false;
			if (importFileInput) importFileInput.value = '';
		}
	}

	async function copyEmbed(id: string) {
		await navigator.clipboard.writeText(`\`\`\`excalidraw\n${id}\n\`\`\``);
		toast.success('Copied Excalidraw Markdown embed block');
	}

	async function handleDelete(id: string, title: string) {
		isBusy = true;
		try {
			await deleteDrawingCommand({ id });
			toast.success(`Deleted "${title}"`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to delete drawing');
		} finally {
			isBusy = false;
		}
	}
</script>

<svelte:head>
	<title>Canvas & Excalidraw Studio · Lolobase</title>
</svelte:head>

<div class="space-y-6">
	<div class="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
		<div class="space-y-1">
			<h1 class="flex items-center gap-2 text-2xl font-bold tracking-tight">
				<PenTool class="size-6 shrink-0 text-muted-foreground" />
				<span>Canvas & Excalidraw Studio</span>
			</h1>
			<p class="text-sm text-muted-foreground">
				Draw architecture diagrams, import <code class="font-mono text-xs">.excalidraw</code> files, and embed them in any wiki page
			</p>
		</div>

		<div class="flex items-center gap-2">
			<input
				bind:this={importFileInput}
				type="file"
				accept=".excalidraw,.json"
				class="hidden"
				onchange={(e) => handleImportFile(e.currentTarget.files)}
			/>
			<Button variant="outline" size="sm" class="gap-1.5" onclick={() => importFileInput?.click()}>
				<Upload class="size-4" />
				Import .excalidraw
			</Button>
			<Button size="sm" class="gap-1.5" onclick={() => (createOpen = true)}>
				<Plus class="size-4" />
				New Canvas
			</Button>
		</div>
	</div>

	<AsyncBoundary>
		{@const drawings = await fetchDrawings()}
		{#if drawings.length === 0}
			<EmptyState
				icon={PenTool}
				title="No drawings in this workspace yet"
				description="Create a blank canvas or import an existing .excalidraw file to embed into your wiki pages."
			>
				{#snippet action()}
					<Button onclick={() => (createOpen = true)} class="gap-1.5">
						<Plus class="size-4" />
						Create First Canvas
					</Button>
				{/snippet}
			</EmptyState>
		{:else}
			<div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
				{#each drawings as item (item.id)}
					<Card.Root class="flex flex-col justify-between">
						<Card.Header class="pb-2">
							<div class="flex items-start justify-between gap-2">
								<Card.Title class="truncate text-base">{item.title}</Card.Title>
								<Badge variant="secondary" class="shrink-0 text-[10px]">
									{item.elementCount} shapes
								</Badge>
							</div>
							{#if item.description}
								<Card.Description class="line-clamp-2 text-xs">{item.description}</Card.Description>
							{/if}
						</Card.Header>
						<Card.Content class="space-y-3 pt-2">
							<div class="flex items-center justify-between text-xs text-muted-foreground">
								<span>by {item.createdBy}</span>
								<span class="flex items-center gap-1">
									<Clock class="size-3" />
									{formatRelativeDate(item.updatedAt)}
								</span>
							</div>

							<div class="flex items-center gap-1.5 border-t border-border pt-3">
								<Button
									href={`/_draw/${encodeURIComponent(item.id)}`}
									size="sm"
									class="h-8 flex-1 text-xs"
								>
									Open Canvas
								</Button>
								<Button
									type="button"
									variant="outline"
									size="sm"
									class="h-8 gap-1 text-xs"
									onclick={() => copyEmbed(item.id)}
								>
									<Copy class="size-3.5" />
									Embed
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									class="size-8 text-muted-foreground hover:text-destructive"
									disabled={isBusy}
									onclick={() => handleDelete(item.id, item.title)}
									aria-label={`Delete ${item.title}`}
								>
									<Trash2 class="size-3.5" />
								</Button>
							</div>
						</Card.Content>
					</Card.Root>
				{/each}
			</div>
		{/if}
	</AsyncBoundary>
</div>

<Dialog.Root bind:open={createOpen}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>New Drawing Canvas</Dialog.Title>
			<Dialog.Description>
				Saved in Excalidraw v2 JSON format inside your local SurrealDB workspace.
			</Dialog.Description>
		</Dialog.Header>
		<form onsubmit={handleCreate} class="space-y-4">
			<div class="space-y-1.5">
				<Label for="draw-title">Title</Label>
				<Input id="draw-title" bind:value={newTitle} placeholder="System Architecture Sketch" required />
			</div>
			<div class="space-y-1.5">
				<Label for="draw-desc">Description (optional)</Label>
				<Input id="draw-desc" bind:value={newDesc} placeholder="High-level data flow" />
			</div>
			<Dialog.Footer>
				<Button type="button" variant="outline" onclick={() => (createOpen = false)}>Cancel</Button>
				<Button type="submit" disabled={isBusy}>Create & Open</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
