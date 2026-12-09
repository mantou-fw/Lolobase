<script lang="ts">
	import { Calendar, CheckSquare, FileText, StickyNote, Trash2 } from '@lucide/svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import {
		getChecklistProgress,
		getTaskDueStatus,
		isDoneColumn
	} from '#lib/domain/kanban/kanban-order.js';
	import type { KanbanColumn, KanbanTask, TaskPriority } from '#lib/domain/kanban/kanban.types.js';

	interface Props {
		columns: KanbanColumn[];
		tasks: KanbanTask[];
		canWrite: boolean;
		onOpenTask: (task: KanbanTask) => void;
		onMoveTask: (taskId: string, targetColumnId: string, targetIndex: number) => void;
		onDeleteTask: (task: KanbanTask) => void;
	}

	let { columns, tasks, canWrite, onOpenTask, onMoveTask, onDeleteTask }: Props = $props();

	const priorityStyles: Record<TaskPriority, string> = {
		urgent: 'border-rose-500/40 bg-rose-500/15 text-rose-700 dark:text-rose-300',
		high: 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300',
		medium: 'border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300',
		low: 'border-border bg-muted text-muted-foreground'
	};

	function columnTasks(columnId: string): KanbanTask[] {
		return tasks
			.filter((t) => t.columnId === columnId)
			.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
	}
</script>

<div class="space-y-4">
	{#each columns as column (column.id)}
		{@const items = columnTasks(column.id)}
		<div class="overflow-hidden rounded-xl border border-border bg-card">
			<div class="flex items-center justify-between border-b border-border bg-muted/40 px-4 py-2">
				<span class="text-sm font-semibold">{column.title}</span>
				<Badge variant="secondary" class="h-5 px-1.5 text-[10px]">{items.length}</Badge>
			</div>

			{#if items.length === 0}
				<p class="px-4 py-4 text-xs text-muted-foreground">No tasks in this column.</p>
			{:else}
				<div class="divide-y divide-border">
					{#each items as task (task.id)}
						{@const progress = getChecklistProgress(task.checklist)}
						{@const dueStatus = getTaskDueStatus(task.dueDate, isDoneColumn(column))}
						<div class="flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm hover:bg-muted/25">
							<button
								type="button"
								onclick={() => onOpenTask(task)}
								class="min-w-[180px] flex-1 truncate text-left font-medium text-foreground hover:text-primary"
							>
								{task.title}
							</button>

							<div class="flex flex-wrap items-center gap-2 text-xs">
								<span
									class="inline-flex rounded border px-1.5 py-0.5 text-[10px] font-medium uppercase {priorityStyles[
										task.priority
									]}"
								>
									{task.priority}
								</span>

								{#if progress.total > 0}
									<span class="inline-flex items-center gap-1 text-muted-foreground">
										<CheckSquare class="size-3" />
										{progress.completed}/{progress.total}
									</span>
								{/if}

								{#if task.dueDate}
									<span
										class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] {dueStatus ===
										'overdue'
											? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
											: dueStatus === 'due-soon'
												? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
												: 'text-muted-foreground'}"
									>
										<Calendar class="size-3" />
										{task.dueDate}
									</span>
								{/if}

								{#if task.assigneeName}
									<Badge variant="outline" class="text-[11px]">{task.assigneeName}</Badge>
								{/if}

								{#if task.linkedPagePath}
									<a
										href={`/${task.linkedPagePath}`}
										class="inline-flex items-center gap-1 text-primary hover:underline"
									>
										<FileText class="size-3" />
										Wiki
									</a>
								{/if}

								{#if task.linkedNoteId}
									<a
										href={`/_notes?id=${encodeURIComponent(task.linkedNoteId)}`}
										class="inline-flex items-center gap-1 text-amber-600 hover:underline dark:text-amber-300"
									>
										<StickyNote class="size-3" />
										Note
									</a>
								{/if}

								{#if canWrite}
									<select
										value={task.columnId}
										aria-label={`Change column for ${task.title}`}
										onchange={(e) => onMoveTask(task.id, e.currentTarget.value, 0)}
										class="h-7 rounded-md border border-input bg-background px-2 text-xs"
									>
										{#each columns as colOpt (colOpt.id)}
											<option value={colOpt.id}>{colOpt.title}</option>
										{/each}
									</select>

									<Button
										type="button"
										variant="ghost"
										size="icon"
										class="size-7 text-muted-foreground hover:text-destructive"
										onclick={() => onDeleteTask(task)}
										aria-label={`Delete ${task.title}`}
									>
										<Trash2 class="size-3.5" />
									</Button>
								{/if}
							</div>
						</div>
					{/each}
				</div>
			{/if}
		</div>
	{/each}
</div>
