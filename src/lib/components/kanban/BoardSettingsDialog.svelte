<script lang="ts">
	import { ArrowDown, ArrowUp, Plus, Trash2 } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { DEFAULT_KANBAN_COLUMNS } from '#lib/domain/kanban/kanban.schema.js';
	import {
		KANBAN_COLUMN_COLORS,
		type KanbanBoardSummary,
		type KanbanColumn,
		type KanbanColumnColor
	} from '#lib/domain/kanban/kanban.types.js';
	import { normalizeSegment } from '#lib/domain/page/page-path.js';
	import {
		createKanbanBoardCommand,
		deleteKanbanBoardCommand,
		updateKanbanBoardCommand
	} from '#lib/remote/kanban.remote.js';

	interface Props {
		open: boolean;
		mode: 'create' | 'edit';
		board?: KanbanBoardSummary | null;
		canDelete?: boolean;
		onSaved?: (board: KanbanBoardSummary) => void;
		onDeleted?: (deletedId: string) => void;
	}

	let {
		open = $bindable(false),
		mode,
		board = null,
		canDelete = false,
		onSaved,
		onDeleted
	}: Props = $props();

	let title = $state('');
	let description = $state('');
	let icon = $state('📋');
	let columns = $state<KanbanColumn[]>([]);
	let isSubmitting = $state(false);
	let deleteConfirmOpen = $state(false);

	function initializeForm() {
		if (mode === 'edit' && board) {
			title = board.title;
			description = board.description;
			icon = board.icon || '📋';
			columns = board.columns.map((col, idx) => ({ ...col, position: idx }));
		} else {
			title = '';
			description = '';
			icon = '📋';
			columns = DEFAULT_KANBAN_COLUMNS.map((col, idx) => ({ ...col, position: idx }));
		}
	}

	function addColumn() {
		if (columns.length >= 12) return;
		const nextIdx = columns.length;
		columns = [
			...columns,
			{
				id: `col-${Date.now().toString(36)}`,
				title: `Column ${nextIdx + 1}`,
				color: KANBAN_COLUMN_COLORS[nextIdx % KANBAN_COLUMN_COLORS.length],
				wipLimit: 0,
				position: nextIdx
			}
		];
	}

	function removeColumn(index: number) {
		if (columns.length <= 1) return;
		columns = columns
			.filter((_, i) => i !== index)
			.map((col, idx) => ({ ...col, position: idx }));
	}

	function moveColumn(index: number, delta: -1 | 1) {
		const target = index + delta;
		if (target < 0 || target >= columns.length) return;
		const next = [...columns];
		const [item] = next.splice(index, 1);
		next.splice(target, 0, item);
		columns = next.map((col, idx) => ({ ...col, position: idx }));
	}

	async function handleSubmit(event: SubmitEvent) {
		event.preventDefault();
		if (!title.trim() || columns.length === 0) return;

		const preparedColumns = columns.map((col, idx) => ({
			id: col.id || normalizeSegment(col.title) || `col-${idx + 1}`,
			title: col.title.trim() || `Column ${idx + 1}`,
			color: col.color as KanbanColumnColor,
			wipLimit: Math.max(0, Number(col.wipLimit) || 0),
			position: idx
		}));

		isSubmitting = true;
		try {
			const saved =
				mode === 'edit' && board
					? await updateKanbanBoardCommand({
							id: board.id,
							title: title.trim(),
							description: description.trim(),
							icon: icon.trim() || '📋',
							columns: preparedColumns
						})
					: await createKanbanBoardCommand({
							title: title.trim(),
							description: description.trim(),
							icon: icon.trim() || '📋',
							columns: preparedColumns
						});

			open = false;
			toast.success(mode === 'edit' ? `Updated "${saved.title}"` : `Created board "${saved.title}"`);
			onSaved?.(saved);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to save Kanban board');
		} finally {
			isSubmitting = false;
		}
	}

	async function handleDelete() {
		if (!board) return;
		isSubmitting = true;
		try {
			await deleteKanbanBoardCommand({ id: board.id });
			deleteConfirmOpen = false;
			open = false;
			toast.success(`Deleted board "${board.title}"`);
			onDeleted?.(board.id);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to delete board');
		} finally {
			isSubmitting = false;
		}
	}
</script>

<Dialog.Root
	bind:open
	onOpenChange={(isOpen) => {
		if (isOpen) initializeForm();
	}}
>
	<Dialog.Content class="max-h-[90vh] overflow-y-auto sm:max-w-xl">
		<Dialog.Header>
			<Dialog.Title>{mode === 'edit' ? 'Board Settings & Columns' : 'Create Kanban Board'}</Dialog.Title>
			<Dialog.Description>
				Configure board details and workflow columns. Tasks in deleted columns are safely moved to the first remaining column.
			</Dialog.Description>
		</Dialog.Header>

		<form onsubmit={handleSubmit} class="space-y-4">
			<div class="grid gap-3 sm:grid-cols-[80px_1fr]">
				<div class="space-y-1.5">
					<Label for="board-icon">Icon</Label>
					<Input id="board-icon" bind:value={icon} class="text-center text-base" maxlength={8} />
				</div>
				<div class="space-y-1.5">
					<Label for="board-title">Board Title</Label>
					<Input id="board-title" bind:value={title} placeholder="Product Roadmap" required />
				</div>
			</div>

			<div class="space-y-1.5">
				<Label for="board-desc">Description (optional)</Label>
				<Input id="board-desc" bind:value={description} placeholder="Track sprint deliverables and milestones" />
			</div>

			<div class="space-y-2">
				<div class="flex items-center justify-between">
					<Label>Columns ({columns.length}/12)</Label>
					<Button
						type="button"
						variant="outline"
						size="sm"
						class="h-7 gap-1 text-xs"
						disabled={columns.length >= 12}
						onclick={addColumn}
					>
						<Plus class="size-3.5" />
						Add Column
					</Button>
				</div>

				<div class="space-y-2">
					{#each columns as col, index (col.id)}
						<div class="grid grid-cols-[1fr_105px_72px_auto] items-center gap-1.5 rounded-md border border-border bg-muted/20 p-2">
							<Input
								bind:value={col.title}
								placeholder="Column name"
								class="h-8 text-xs"
								required
							/>
							<select
								bind:value={col.color}
								aria-label="Column color"
								class="h-8 rounded-md border border-input bg-background px-2 text-xs capitalize"
							>
								{#each KANBAN_COLUMN_COLORS as colorOpt (colorOpt)}
									<option value={colorOpt}>{colorOpt}</option>
								{/each}
							</select>
							<Input
								type="number"
								min={0}
								max={999}
								bind:value={col.wipLimit}
								title="WIP Limit (0 = unlimited)"
								placeholder="WIP"
								class="h-8 text-xs"
							/>
							<div class="flex items-center gap-0.5">
								<Button
									type="button"
									variant="ghost"
									size="icon"
									class="size-7"
									disabled={index === 0}
									onclick={() => moveColumn(index, -1)}
									aria-label="Move column up"
								>
									<ArrowUp class="size-3.5" />
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									class="size-7"
									disabled={index === columns.length - 1}
									onclick={() => moveColumn(index, 1)}
									aria-label="Move column down"
								>
									<ArrowDown class="size-3.5" />
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									class="size-7 text-muted-foreground hover:text-destructive"
									disabled={columns.length <= 1}
									onclick={() => removeColumn(index)}
									aria-label="Remove column"
								>
									<Trash2 class="size-3.5" />
								</Button>
							</div>
						</div>
					{/each}
				</div>
				<p class="text-[11px] text-muted-foreground">
					Tip: Set WIP (Work In Progress) limit to 0 for unlimited tasks in a column.
				</p>
			</div>

			<Dialog.Footer class="flex-wrap justify-between gap-2">
				{#if mode === 'edit' && canDelete}
					<Button
						type="button"
						variant="destructive"
						size="sm"
						onclick={() => (deleteConfirmOpen = true)}
					>
						Delete Board
					</Button>
				{:else}
					<div></div>
				{/if}

				<div class="flex items-center gap-2">
					<Button type="button" variant="outline" onclick={() => (open = false)}>Cancel</Button>
					<Button type="submit" disabled={isSubmitting}>
						{isSubmitting ? 'Saving...' : mode === 'edit' ? 'Save Board' : 'Create Board'}
					</Button>
				</div>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>

<AlertDialog.Root bind:open={deleteConfirmOpen}>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>Delete board "{board?.title}"?</AlertDialog.Title>
			<AlertDialog.Description>
				All task cards on this board will be permanently deleted. This cannot be undone.
			</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
			<AlertDialog.Action onclick={handleDelete}>Delete Board</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
