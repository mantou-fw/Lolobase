<script lang="ts">
	import { AlertTriangle, Plus } from '@lucide/svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import type {
		KanbanColumn,
		KanbanColumnColor,
		KanbanTask
	} from '#lib/domain/kanban/kanban.types.js';
	import KanbanCard from './KanbanCard.svelte';

	interface Props {
		columns: KanbanColumn[];
		tasks: KanbanTask[];
		canWrite: boolean;
		onOpenTask: (task: KanbanTask) => void;
		onQuickAddTask: (columnId: string, title: string) => void;
		onMoveTask: (taskId: string, targetColumnId: string, targetIndex: number) => void;
		onDeleteTask: (task: KanbanTask) => void;
	}

	let {
		columns,
		tasks,
		canWrite,
		onOpenTask,
		onQuickAddTask,
		onMoveTask,
		onDeleteTask
	}: Props = $props();

	let draggingTaskId = $state<string | null>(null);
	let dropTarget = $state<{ columnId: string; index: number } | null>(null);
	let quickAddDrafts = $state<Record<string, string>>({});

	const columnDotClass: Record<KanbanColumnColor, string> = {
		slate: 'bg-slate-400',
		sky: 'bg-sky-500',
		amber: 'bg-amber-500',
		emerald: 'bg-emerald-500',
		violet: 'bg-violet-500',
		rose: 'bg-rose-500'
	};

	function tasksForColumn(columnId: string): KanbanTask[] {
		return tasks
			.filter((t) => t.columnId === columnId)
			.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
	}

	function handleDragStart(event: DragEvent, task: KanbanTask) {
		if (!canWrite) return;
		draggingTaskId = task.id;
		event.dataTransfer?.setData('text/plain', task.id);
		if (event.dataTransfer) {
			event.dataTransfer.effectAllowed = 'move';
		}
	}

	function handleDragEnd() {
		draggingTaskId = null;
		dropTarget = null;
	}

	function handleCardDragOver(event: DragEvent, columnId: string, index: number) {
		if (!canWrite || !draggingTaskId) return;
		event.preventDefault();
		event.stopPropagation();
		if (event.dataTransfer) {
			event.dataTransfer.dropEffect = 'move';
		}
		if (dropTarget?.columnId !== columnId || dropTarget?.index !== index) {
			dropTarget = { columnId, index };
		}
	}

	function handleColumnDragOver(event: DragEvent, columnId: string, fallbackIndex: number) {
		if (!canWrite || !draggingTaskId) return;
		event.preventDefault();
		if (event.dataTransfer) {
			event.dataTransfer.dropEffect = 'move';
		}
		if (dropTarget?.columnId !== columnId) {
			dropTarget = { columnId, index: fallbackIndex };
		}
	}

	function handleDrop(event: DragEvent, columnId: string, fallbackIndex: number) {
		if (!canWrite) return;
		event.preventDefault();
		event.stopPropagation();
		const taskId = draggingTaskId || event.dataTransfer?.getData('text/plain') || '';
		const targetIndex =
			dropTarget && dropTarget.columnId === columnId ? dropTarget.index : fallbackIndex;
		draggingTaskId = null;
		dropTarget = null;
		if (!taskId) return;
		onMoveTask(taskId, columnId, targetIndex);
	}

	function submitQuickAdd(event: SubmitEvent, columnId: string) {
		event.preventDefault();
		const title = (quickAddDrafts[columnId] ?? '').trim();
		if (!title) return;
		quickAddDrafts[columnId] = '';
		onQuickAddTask(columnId, title);
	}
</script>

<div class="flex gap-4 overflow-x-auto pb-4">
	{#each columns as column (column.id)}
		{@const colTasks = tasksForColumn(column.id)}
		{@const overWip = column.wipLimit > 0 && colTasks.length > column.wipLimit}
		{@const isColumnTarget = dropTarget?.columnId === column.id}

		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			ondragover={(e) => handleColumnDragOver(e, column.id, colTasks.length)}
			ondrop={(e) => handleDrop(e, column.id, colTasks.length)}
			class="flex w-80 shrink-0 flex-col rounded-xl border bg-muted/30 transition-colors {isColumnTarget
				? 'border-primary/60 bg-primary/5'
				: overWip
					? 'border-amber-500/60'
					: 'border-border'}"
		>
			<div class="flex items-center justify-between gap-2 border-b border-border/80 px-3 py-2.5">
				<div class="flex min-w-0 items-center gap-2">
					<span class="size-2.5 shrink-0 rounded-full {columnDotClass[column.color]}"></span>
					<h2 class="truncate text-sm font-semibold text-foreground">{column.title}</h2>
					<Badge variant={overWip ? 'destructive' : 'secondary'} class="h-5 px-1.5 text-[10px]">
						{colTasks.length}{column.wipLimit > 0 ? ` / ${column.wipLimit}` : ''}
					</Badge>
				</div>

				{#if overWip}
					<span
						title={`Exceeds WIP limit of ${column.wipLimit}`}
						class="text-amber-600 dark:text-amber-400"
					>
						<AlertTriangle class="size-3.5" />
					</span>
				{/if}
			</div>

			<div class="flex min-h-[140px] flex-1 flex-col gap-2 p-2.5">
				{#each colTasks as task, index (task.id)}
					{@const isInsertHere =
						dropTarget?.columnId === column.id && dropTarget?.index === index}
					<div
						ondragover={(e) => handleCardDragOver(e, column.id, index)}
						ondrop={(e) => handleDrop(e, column.id, index)}
						class="rounded-lg transition-all {isInsertHere
							? 'ring-2 ring-primary ring-offset-2 ring-offset-background'
							: ''} {draggingTaskId === task.id ? 'opacity-45' : ''}"
					>
						<KanbanCard
							{task}
							{column}
							{columns}
							indexInColumn={index}
							totalInColumn={colTasks.length}
							{canWrite}
							onOpen={onOpenTask}
							onMove={onMoveTask}
							onDelete={onDeleteTask}
							onDragStartCard={handleDragStart}
							onDragEndCard={handleDragEnd}
						/>
					</div>
				{/each}

				{#if colTasks.length === 0}
					<div
						class="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border/80 px-3 py-8 text-center text-xs text-muted-foreground"
					>
						{canWrite ? 'Drop a task here or add one below' : 'No tasks in this column'}
					</div>
				{/if}
			</div>

			{#if canWrite}
				<form
					onsubmit={(e) => submitQuickAdd(e, column.id)}
					class="flex items-center gap-1.5 border-t border-border/80 p-2"
				>
					<Input
						bind:value={quickAddDrafts[column.id]}
						placeholder="+ Add task..."
						class="h-8 bg-background text-xs"
					/>
					<Button
						type="submit"
						variant="secondary"
						size="icon"
						class="size-8 shrink-0"
						aria-label={`Add task to ${column.title}`}
					>
						<Plus class="size-3.5" />
					</Button>
				</form>
			{/if}
		</div>
	{/each}
</div>
