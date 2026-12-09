<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import {
		AlertTriangle,
		Copy,
		Kanban,
		LayoutGrid,
		List,
		Plus,
		Search,
		Settings2
	} from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import {
		computeTaskMoveUpdates,
		getTaskDueStatus,
		isDoneColumn
	} from '#lib/domain/kanban/kanban-order.js';
	import type {
		KanbanBoardSummary,
		KanbanBoardWithTasks,
		KanbanMemberOption,
		KanbanTask,
		TaskPriority
	} from '#lib/domain/kanban/kanban.types.js';
	import type { NoteSummary } from '#lib/domain/note/note.types.js';
	import type { PageSummary } from '#lib/domain/page/page.types.js';
	import {
		createKanbanTaskCommand,
		deleteKanbanTaskCommand,
		moveKanbanTaskCommand
	} from '#lib/remote/kanban.remote.js';
	import BoardSettingsDialog from './BoardSettingsDialog.svelte';
	import KanbanBoardView from './KanbanBoardView.svelte';
	import KanbanListView from './KanbanListView.svelte';
	import TaskDetailSheet from './TaskDetailSheet.svelte';

	interface Props {
		boards: KanbanBoardSummary[];
		activeData: KanbanBoardWithTasks;
		members: KanbanMemberOption[];
		pages: PageSummary[];
		notes: NoteSummary[];
		canWrite: boolean;
	}

	let { boards, activeData, members, pages, notes, canWrite }: Props = $props();

	let viewMode = $state<'board' | 'list'>('board');
	let searchQuery = $state('');
	let priorityFilter = $state<'all' | TaskPriority>('all');
	let assigneeFilter = $state('all');
	let overdueOnly = $state(false);

	let localTasks = $state<KanbanTask[]>([]);
	let selectedTask = $state<KanbanTask | null>(null);
	let detailOpen = $state(false);
	let pendingDeleteTask = $state<KanbanTask | null>(null);

	let boardDialogOpen = $state(false);
	let boardDialogMode = $state<'create' | 'edit'>('create');
	let handledDeepLinkTask = $state('');

	let urlTaskId = $derived(page.url.searchParams.get('task') ?? '');

	$effect(() => {
		localTasks = activeData.tasks.map((task) => ({ ...task }));
	});

	$effect(() => {
		if (!urlTaskId || urlTaskId === handledDeepLinkTask) return;
		const found = localTasks.find((t) => t.id === urlTaskId);
		if (found) {
			handledDeepLinkTask = urlTaskId;
			selectedTask = found;
			detailOpen = true;
		}
	});

	let doneColumnIds = $derived(
		new Set(activeData.board.columns.filter((col) => isDoneColumn(col)).map((col) => col.id))
	);

	let filteredTasks = $derived.by(() => {
		const q = searchQuery.trim().toLowerCase();
		return localTasks.filter((task) => {
			if (priorityFilter !== 'all' && task.priority !== priorityFilter) return false;
			if (assigneeFilter === '__unassigned__' && task.assigneeId) return false;
			if (
				assigneeFilter !== 'all' &&
				assigneeFilter !== '__unassigned__' &&
				task.assigneeId !== assigneeFilter
			) {
				return false;
			}
			if (overdueOnly) {
				const status = getTaskDueStatus(task.dueDate, doneColumnIds.has(task.columnId));
				if (status !== 'overdue' && status !== 'due-soon') return false;
			}
			if (q) {
				const haystack = `${task.title}\n${task.description}\n${task.tags.join(' ')}\n${task.assigneeName}`.toLowerCase();
				if (!haystack.includes(q)) return false;
			}
			return true;
		});
	});

	function openCreateBoard() {
		boardDialogMode = 'create';
		boardDialogOpen = true;
	}

	function openEditBoard() {
		boardDialogMode = 'edit';
		boardDialogOpen = true;
	}

	async function copyEmbedBlock() {
		try {
			await navigator.clipboard.writeText(`\`\`\`kanban\n${activeData.board.id}\n\`\`\``);
			toast.success('Copied Kanban Markdown embed block');
		} catch {
			toast.error('Clipboard copy unavailable in this environment');
		}
	}

	async function handleQuickAddTask(columnId: string, title: string) {
		if (!canWrite) return;
		try {
			const created = await createKanbanTaskCommand({
				boardId: activeData.board.id,
				columnId,
				title,
				description: '',
				priority: 'medium',
				dueDate: '',
				tags: [],
				assigneeId: '',
				assigneeName: '',
				checklist: [],
				linkedPagePath: '',
				linkedNoteId: ''
			});
			localTasks = [...localTasks, created];
			toast.success(`Added "${created.title}"`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to create task');
		}
	}

	async function handleMoveTask(taskId: string, targetColumnId: string, targetIndex: number) {
		if (!canWrite) return;
		const previous = localTasks.map((t) => ({ ...t }));
		const updates = computeTaskMoveUpdates(localTasks, taskId, targetColumnId, targetIndex);
		if (updates.length === 0) return;

		const updateMap = new Map(updates.map((u) => [u.id, u]));
		localTasks = localTasks.map((task) => {
			const next = updateMap.get(task.id);
			return next ? { ...task, columnId: next.columnId, position: next.position } : task;
		});

		try {
			const refreshed = await moveKanbanTaskCommand({
				id: taskId,
				targetColumnId,
				targetIndex
			});
			localTasks = refreshed.tasks;
		} catch (err) {
			localTasks = previous;
			toast.error(err instanceof Error ? err.message : 'Unable to move task');
		}
	}

	async function confirmDeleteTask() {
		if (!pendingDeleteTask) return;
		const target = pendingDeleteTask;
		pendingDeleteTask = null;
		try {
			await deleteKanbanTaskCommand({ id: target.id });
			localTasks = localTasks.filter((t) => t.id !== target.id);
			toast.success(`Deleted "${target.title}"`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to delete task');
		}
	}

	function openTask(task: KanbanTask) {
		selectedTask = task;
		detailOpen = true;
	}
</script>

<div class="space-y-4">
	<div class="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
		<div class="space-y-1">
			<div class="flex flex-wrap items-center gap-2">
				<h1 class="flex items-center gap-2 text-2xl font-bold tracking-tight">
					<Kanban class="size-6 shrink-0 text-sky-500" />
					<span>{activeData.board.icon} {activeData.board.title}</span>
				</h1>
				<Badge variant="secondary" class="text-xs">
					{activeData.board.doneCount}/{activeData.board.taskCount} done
				</Badge>
				{#if activeData.board.overdueCount > 0}
					<Badge variant="destructive" class="gap-1 text-xs">
						<AlertTriangle class="size-3" />
						{activeData.board.overdueCount} overdue
					</Badge>
				{/if}
			</div>
			{#if activeData.board.description}
				<p class="text-sm text-muted-foreground">{activeData.board.description}</p>
			{/if}
		</div>

		<div class="flex flex-wrap items-center gap-2">
			<select
				value={activeData.board.id}
				aria-label="Switch Kanban board"
				onchange={(e) => goto(`/_kanban/${encodeURIComponent(e.currentTarget.value)}`)}
				class="h-8 rounded-md border border-input bg-background px-2.5 text-xs font-medium shadow-xs"
			>
				{#each boards as b (b.id)}
					<option value={b.id}>{b.icon} {b.title} ({b.taskCount})</option>
				{/each}
			</select>

			<Button
				type="button"
				variant="outline"
				size="sm"
				class="h-8 gap-1.5 text-xs"
				onclick={copyEmbedBlock}
			>
				<Copy class="size-3.5" />
				Embed
			</Button>

			{#if canWrite}
				<Button
					type="button"
					variant="outline"
					size="sm"
					class="h-8 gap-1.5 text-xs"
					onclick={openEditBoard}
				>
					<Settings2 class="size-3.5" />
					Columns
				</Button>
				<Button type="button" size="sm" class="h-8 gap-1.5 text-xs" onclick={openCreateBoard}>
					<Plus class="size-3.5" />
					New Board
				</Button>
			{/if}
		</div>
	</div>

	<div class="flex flex-wrap items-center justify-between gap-2">
		<div class="flex flex-wrap items-center gap-2">
			<div class="relative w-56">
				<Search
					class="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
				/>
				<Input bind:value={searchQuery} placeholder="Filter tasks..." class="h-8 pl-8 text-xs" />
			</div>

			<select
				bind:value={priorityFilter}
				aria-label="Filter by priority"
				class="h-8 rounded-md border border-input bg-background px-2.5 text-xs"
			>
				<option value="all">All Priorities</option>
				<option value="urgent">Urgent</option>
				<option value="high">High</option>
				<option value="medium">Medium</option>
				<option value="low">Low</option>
			</select>

			<select
				bind:value={assigneeFilter}
				aria-label="Filter by assignee"
				class="h-8 rounded-md border border-input bg-background px-2.5 text-xs"
			>
				<option value="all">All Assignees</option>
				<option value="__unassigned__">Unassigned</option>
				{#each members as member (member.id)}
					<option value={member.id}>{member.name}</option>
				{/each}
			</select>

			<Button
				type="button"
				variant={overdueOnly ? 'default' : 'outline'}
				size="sm"
				class="h-8 text-xs"
				onclick={() => (overdueOnly = !overdueOnly)}
			>
				Due Soon / Overdue
			</Button>
		</div>

		<div class="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
			<Button
				type="button"
				variant={viewMode === 'board' ? 'secondary' : 'ghost'}
				size="sm"
				class="h-7 gap-1.5 px-2.5 text-xs"
				onclick={() => (viewMode = 'board')}
			>
				<LayoutGrid class="size-3.5" />
				Board
			</Button>
			<Button
				type="button"
				variant={viewMode === 'list' ? 'secondary' : 'ghost'}
				size="sm"
				class="h-7 gap-1.5 px-2.5 text-xs"
				onclick={() => (viewMode = 'list')}
			>
				<List class="size-3.5" />
				List
			</Button>
		</div>
	</div>

	{#if viewMode === 'board'}
		<KanbanBoardView
			columns={activeData.board.columns}
			tasks={filteredTasks}
			{canWrite}
			onOpenTask={openTask}
			onQuickAddTask={handleQuickAddTask}
			onMoveTask={handleMoveTask}
			onDeleteTask={(task) => (pendingDeleteTask = task)}
		/>
	{:else}
		<KanbanListView
			columns={activeData.board.columns}
			tasks={filteredTasks}
			{canWrite}
			onOpenTask={openTask}
			onMoveTask={handleMoveTask}
			onDeleteTask={(task) => (pendingDeleteTask = task)}
		/>
	{/if}
</div>

<TaskDetailSheet
	bind:open={detailOpen}
	task={selectedTask}
	columns={activeData.board.columns}
	{members}
	{pages}
	{notes}
	{canWrite}
	onSaved={(updated) => {
		localTasks = localTasks.map((t) => (t.id === updated.id ? updated : t));
	}}
	onDeleted={(deletedId) => {
		localTasks = localTasks.filter((t) => t.id !== deletedId);
		selectedTask = null;
	}}
/>

<BoardSettingsDialog
	bind:open={boardDialogOpen}
	mode={boardDialogMode}
	board={boardDialogMode === 'edit' ? activeData.board : null}
	canDelete={boards.length > 1}
	onSaved={(saved) => {
		if (boardDialogMode === 'create') {
			void goto(`/_kanban/${encodeURIComponent(saved.id)}`);
		}
	}}
	onDeleted={() => {
		void goto('/_kanban');
	}}
/>

<AlertDialog.Root
	open={Boolean(pendingDeleteTask)}
	onOpenChange={(isOpen) => {
		if (!isOpen) pendingDeleteTask = null;
	}}
>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>Delete task "{pendingDeleteTask?.title}"?</AlertDialog.Title>
			<AlertDialog.Description>
				This action permanently deletes the task card and its subtasks.
			</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
			<AlertDialog.Action onclick={confirmDeleteTask}>Delete Task</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
