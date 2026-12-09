<script lang="ts">
	import {
		ArrowDown,
		ArrowRight,
		ArrowUp,
		Calendar,
		CheckSquare,
		FileText,
		MoreHorizontal,
		StickyNote,
		Trash2
	} from '@lucide/svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import {
		getChecklistProgress,
		getTaskDueStatus,
		isDoneColumn
	} from '#lib/domain/kanban/kanban-order.js';
	import type { KanbanColumn, KanbanTask, TaskPriority } from '#lib/domain/kanban/kanban.types.js';

	interface Props {
		task: KanbanTask;
		column: KanbanColumn;
		columns: KanbanColumn[];
		indexInColumn: number;
		totalInColumn: number;
		canWrite: boolean;
		onOpen: (task: KanbanTask) => void;
		onMove: (taskId: string, targetColumnId: string, targetIndex: number) => void;
		onDelete: (task: KanbanTask) => void;
		onDragStartCard: (event: DragEvent, task: KanbanTask) => void;
		onDragEndCard: () => void;
	}

	let {
		task,
		column,
		columns,
		indexInColumn,
		totalInColumn,
		canWrite,
		onOpen,
		onMove,
		onDelete,
		onDragStartCard,
		onDragEndCard
	}: Props = $props();

	const priorityStyles: Record<TaskPriority, string> = {
		urgent: 'border-rose-500/40 bg-rose-500/15 text-rose-700 dark:text-rose-300',
		high: 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300',
		medium: 'border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300',
		low: 'border-border bg-muted text-muted-foreground'
	};

	let dueStatus = $derived(getTaskDueStatus(task.dueDate, isDoneColumn(column)));
	let checklistProgress = $derived(getChecklistProgress(task.checklist));
	let otherColumns = $derived(columns.filter((c) => c.id !== task.columnId));

	function initials(name: string): string {
		const parts = name.trim().split(/\s+/).filter(Boolean);
		if (parts.length === 0) return '?';
		return parts
			.slice(0, 2)
			.map((p) => p[0]?.toUpperCase() ?? '')
			.join('');
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	draggable={canWrite}
	ondragstart={(e) => onDragStartCard(e, task)}
	ondragend={onDragEndCard}
	class="group rounded-lg border border-border bg-background p-3 shadow-xs transition-all hover:border-primary/40 hover:shadow-sm {canWrite
		? 'cursor-grab active:cursor-grabbing'
		: ''}"
>
	<div class="flex items-start justify-between gap-2">
		<button
			type="button"
			onclick={() => onOpen(task)}
			class="min-w-0 flex-1 text-left text-sm font-medium text-foreground hover:text-primary"
		>
			{task.title}
		</button>

		{#if canWrite}
			<DropdownMenu.Root>
				<DropdownMenu.Trigger
					class="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground opacity-70 hover:bg-muted hover:text-foreground hover:opacity-100"
					aria-label="Task actions"
				>
					<MoreHorizontal class="size-3.5" />
				</DropdownMenu.Trigger>
				<DropdownMenu.Content align="end" class="w-48">
					<DropdownMenu.Item onclick={() => onOpen(task)}>Edit task details</DropdownMenu.Item>
					{#if indexInColumn > 0}
						<DropdownMenu.Item
							onclick={() => onMove(task.id, task.columnId, indexInColumn - 1)}
						>
							<ArrowUp class="mr-2 size-3.5" />
							Move up
						</DropdownMenu.Item>
					{/if}
					{#if indexInColumn < totalInColumn - 1}
						<DropdownMenu.Item
							onclick={() => onMove(task.id, task.columnId, indexInColumn + 1)}
						>
							<ArrowDown class="mr-2 size-3.5" />
							Move down
						</DropdownMenu.Item>
					{/if}
					{#if otherColumns.length > 0}
						<DropdownMenu.Separator />
						<DropdownMenu.Label class="text-[11px] font-normal text-muted-foreground">
							Move to column
						</DropdownMenu.Label>
						{#each otherColumns as destCol (destCol.id)}
							<DropdownMenu.Item onclick={() => onMove(task.id, destCol.id, 0)}>
								<ArrowRight class="mr-2 size-3.5" />
								{destCol.title}
							</DropdownMenu.Item>
						{/each}
					{/if}
					<DropdownMenu.Separator />
					<DropdownMenu.Item
						class="text-destructive focus:text-destructive"
						onclick={() => onDelete(task)}
					>
						<Trash2 class="mr-2 size-3.5" />
						Delete task
					</DropdownMenu.Item>
				</DropdownMenu.Content>
			</DropdownMenu.Root>
		{/if}
	</div>

	{#if task.tags.length > 0}
		<div class="mt-2 flex flex-wrap gap-1">
			{#each task.tags.slice(0, 4) as tag (tag)}
				<Badge variant="outline" class="h-4 px-1.5 text-[10px] font-normal">#{tag}</Badge>
			{/each}
		</div>
	{/if}

	{#if checklistProgress.total > 0}
		<div class="mt-2.5 space-y-1">
			<div class="flex items-center justify-between text-[11px] text-muted-foreground">
				<span class="inline-flex items-center gap-1">
					<CheckSquare class="size-3" />
					{checklistProgress.completed}/{checklistProgress.total}
				</span>
				<span>{checklistProgress.percent}%</span>
			</div>
			<div class="h-1.5 w-full overflow-hidden rounded-full bg-muted">
				<div
					class="h-full rounded-full bg-emerald-500 transition-all"
					style:width={`${checklistProgress.percent}%`}
				></div>
			</div>
		</div>
	{/if}

	<div class="mt-2.5 flex flex-wrap items-center justify-between gap-1.5 pt-1 text-[11px]">
		<div class="flex flex-wrap items-center gap-1.5">
			<span
				class="inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium uppercase {priorityStyles[
					task.priority
				]}"
			>
				{task.priority}
			</span>

			{#if task.dueDate}
				<span
					class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium {dueStatus ===
					'overdue'
						? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
						: dueStatus === 'due-soon'
							? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
							: 'bg-muted text-muted-foreground'}"
				>
					<Calendar class="size-2.5" />
					{task.dueDate}
				</span>
			{/if}

			{#if task.linkedPagePath}
				<a
					href={`/${task.linkedPagePath}`}
					onclick={(e) => e.stopPropagation()}
					title={`Linked Wiki Page: /${task.linkedPagePath}`}
					class="inline-flex items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-[10px] text-primary hover:underline"
				>
					<FileText class="size-2.5" />
					Wiki
				</a>
			{/if}

			{#if task.linkedNoteId}
				<a
					href={`/_notes?id=${encodeURIComponent(task.linkedNoteId)}`}
					onclick={(e) => e.stopPropagation()}
					title="Open linked Note"
					class="inline-flex items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-[10px] text-amber-600 hover:underline dark:text-amber-300"
				>
					<StickyNote class="size-2.5" />
					Note
				</a>
			{/if}
		</div>

		{#if task.assigneeName}
			<span
				title={`Assigned to ${task.assigneeName}`}
				class="inline-flex size-5 items-center justify-center rounded-full bg-primary/15 text-[10px] font-semibold text-primary"
			>
				{initials(task.assigneeName)}
			</span>
		{/if}
	</div>
</div>
