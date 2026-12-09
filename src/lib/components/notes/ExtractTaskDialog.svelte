<script lang="ts">
	import { Kanban } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import type { KanbanBoardSummary, TaskPriority } from '#lib/domain/kanban/kanban.types.js';
	import { fetchKanbanBoards } from '#lib/remote/kanban.remote.js';
	import { extractNoteTaskCommand } from '#lib/remote/notes.remote.js';

	interface Props {
		open: boolean;
		noteId: string;
		defaultTitle: string;
		defaultDescription?: string;
		onCreated?: (boardId: string, taskId: string) => void;
	}

	let {
		open = $bindable(false),
		noteId,
		defaultTitle,
		defaultDescription = '',
		onCreated
	}: Props = $props();

	let boards = $state<KanbanBoardSummary[]>([]);
	let selectedBoardId = $state('');
	let selectedColumnId = $state('');
	let title = $state('');
	let description = $state('');
	let priority = $state<TaskPriority>('medium');
	let isLoading = $state(false);
	let isSubmitting = $state(false);

	let activeBoard = $derived(boards.find((b) => b.id === selectedBoardId) ?? boards[0] ?? null);

	$effect(() => {
		if (!activeBoard) return;
		if (!activeBoard.columns.some((col) => col.id === selectedColumnId)) {
			selectedColumnId = activeBoard.columns[0]?.id ?? '';
		}
	});

	async function loadBoardsAndInit() {
		title = defaultTitle;
		description = defaultDescription;
		priority = 'medium';
		isLoading = true;
		try {
			boards = await fetchKanbanBoards();
			if (boards.length > 0) {
				selectedBoardId = boards[0].id;
				selectedColumnId = boards[0].columns[0]?.id ?? '';
			}
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to load Kanban boards');
		} finally {
			isLoading = false;
		}
	}

	async function handleSubmit(event: SubmitEvent) {
		event.preventDefault();
		if (!selectedBoardId || !selectedColumnId || !title.trim()) return;
		isSubmitting = true;
		try {
			const created = await extractNoteTaskCommand({
				noteId,
				boardId: selectedBoardId,
				columnId: selectedColumnId,
				title: title.trim(),
				description: description.trim(),
				priority
			});
			open = false;
			toast.success(`Added task "${created.title}" to Kanban`);
			onCreated?.(created.boardId, created.id);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to create Kanban task');
		} finally {
			isSubmitting = false;
		}
	}
</script>

<Dialog.Root
	bind:open
	onOpenChange={(isOpen) => {
		if (isOpen) void loadBoardsAndInit();
	}}
>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title class="flex items-center gap-2">
				<Kanban class="size-4 text-primary" />
				<span>Send to Kanban Board</span>
			</Dialog.Title>
			<Dialog.Description>
				Create a tracked Kanban task card linked back to this note.
			</Dialog.Description>
		</Dialog.Header>

		{#if isLoading}
			<p class="py-6 text-center text-sm text-muted-foreground">Loading Kanban boards...</p>
		{:else}
			<form onsubmit={handleSubmit} class="space-y-4">
				<div class="space-y-1.5">
					<Label for="extract-task-title">Task Title</Label>
					<Input id="extract-task-title" bind:value={title} required />
				</div>

				<div class="grid gap-3 sm:grid-cols-2">
					<div class="space-y-1.5">
						<Label for="extract-task-board">Board</Label>
						<select
							id="extract-task-board"
							bind:value={selectedBoardId}
							class="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
						>
							{#each boards as board (board.id)}
								<option value={board.id}>{board.icon} {board.title}</option>
							{/each}
						</select>
					</div>

					<div class="space-y-1.5">
						<Label for="extract-task-column">Column</Label>
						<select
							id="extract-task-column"
							bind:value={selectedColumnId}
							class="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
						>
							{#each activeBoard?.columns ?? [] as col (col.id)}
								<option value={col.id}>{col.title}</option>
							{/each}
						</select>
					</div>
				</div>

				<div class="space-y-1.5">
					<Label for="extract-task-priority">Priority</Label>
					<select
						id="extract-task-priority"
						bind:value={priority}
						class="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
					>
						<option value="low">Low</option>
						<option value="medium">Medium</option>
						<option value="high">High</option>
						<option value="urgent">Urgent</option>
					</select>
				</div>

				<div class="space-y-1.5">
					<Label for="extract-task-desc">Description (optional)</Label>
					<Textarea id="extract-task-desc" bind:value={description} rows={3} />
				</div>

				<Dialog.Footer>
					<Button type="button" variant="outline" onclick={() => (open = false)}>Cancel</Button>
					<Button type="submit" disabled={isSubmitting || !selectedBoardId}>
						{isSubmitting ? 'Adding Task...' : 'Add to Kanban'}
					</Button>
				</Dialog.Footer>
			</form>
		{/if}
	</Dialog.Content>
</Dialog.Root>
