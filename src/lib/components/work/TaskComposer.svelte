<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { TASK_PRIORITIES, type KanbanBoardSummary, type KanbanMemberOption, type TaskPriority } from '#lib/domain/kanban/kanban.types.js';
	import { isDoneColumn } from '#lib/domain/kanban/kanban-order.js';
	import type { WorkSource } from '#lib/domain/work/work.js';
	import { createKanbanTaskCommand } from '#lib/remote/kanban.remote.js';

	let { boards, members, userId, source, cancel, created }: {
		boards: KanbanBoardSummary[];
		members: KanbanMemberOption[];
		userId: string;
		source: WorkSource | null;
		cancel: () => void;
		created: () => void;
	} = $props();

	let title = $state('');
	let boardId = $state('');
	let board = $derived(boards.find((b) => b.id === boardId) ?? boards[0]);
	let initial = $derived(board.columns.find((c) => c.id === 'todo') ?? board.columns.find((c) => !isDoneColumn(c)) ?? board.columns[0]);
	let columnId = $state('');
	let assigneeId = $state<string | undefined>();
	let priority = $state<TaskPriority>('medium');
	let dueDate = $state('');
	let saving = $state(false);
	let error = $state('');

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (saving || !title.trim()) return;
		saving = true;
		error = '';
		const member = members.find((m) => m.id === (assigneeId ?? userId));
		try {
			await createKanbanTaskCommand({
				title: title.trim(), boardId: board.id, columnId: columnId || initial.id,
				assigneeId: member?.id ?? '', assigneeName: member?.name ?? '', dueDate, priority,
				description: '',
				linkedPagePath: source?.pagePath ?? '', linkedNoteId: source?.kind === 'note' ? source.id : '',
				tags: [], checklist: []
			});
			toast.success('Task created on ' + board.title);
			created();
		} catch {
			error = 'Could not create this task. Check the board, due date and your edit access.';
		} finally {
			saving = false;
		}
	}
</script>

<form onsubmit={submit} class="space-y-4">
	{#if source}
		<p class="text-sm text-muted-foreground wrap-anywhere">Links to {source.title}. The task is shared with the workspace.</p>
	{/if}
	<label>Task title
		<Input bind:value={title} required maxlength={180} placeholder="What needs to happen?" />
	</label>
	<div class="grid grid-cols-2 gap-3">
		<label>Board
			<select value={board.id} onchange={(event) => { boardId = event.currentTarget.value; columnId = ''; }}>
				{#each boards as b (b.id)}<option value={b.id}>{b.title}</option>{/each}
			</select>
		</label>
		<label>Column
			<select value={columnId || initial.id} onchange={(event) => columnId = event.currentTarget.value}>
				{#each board.columns as c (c.id)}<option value={c.id}>{c.title}</option>{/each}
			</select>
		</label>
		<label>Assign to
			<select value={assigneeId ?? userId} onchange={(event) => assigneeId = event.currentTarget.value}>
				<option value="">Unassigned</option>
				{#each members as m (m.id)}<option value={m.id}>{m.name}{m.id === userId ? ' (me)' : ''}</option>{/each}
			</select>
		</label>
		<label>Priority
			<select bind:value={priority}>
				{#each TASK_PRIORITIES as p (p)}<option value={p}>{p[0].toUpperCase() + p.slice(1)}</option>{/each}
			</select>
		</label>
	</div>
	<label>Due date <Input type="date" bind:value={dueDate} /></label>
	{#if error}<p role="alert" class="text-sm text-destructive">{error}</p>{/if}
	<div class="flex justify-end gap-2">
		<Button variant="ghost" onclick={cancel} disabled={saving}>Cancel</Button>
		<Button type="submit" disabled={saving || !title.trim()}>{saving ? 'Creating…' : 'Create task'}</Button>
	</div>
</form>

<style>
	label { display: grid; gap: .4rem; min-width: 0; font-size: .875rem; font-weight: 500; }
	select { width: 100%; height: 2.25rem; background: var(--background); color: var(--foreground); border: 1px solid var(--input); border-radius: .45rem; padding-inline: .5rem; font-weight: 400; }
</style>
