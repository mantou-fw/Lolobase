<script lang="ts">
	import { CheckSquare, Eye, FileText, Pencil, Plus, Save, StickyNote, Trash2, X } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import TagInput from '#lib/components/editor/TagInput.svelte';
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import * as Sheet from '#lib/components/ui/sheet/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import MarkdownContent from '#lib/components/wiki/MarkdownContent.svelte';
	import { getChecklistProgress } from '#lib/domain/kanban/kanban-order.js';
	import type {
		KanbanColumn,
		KanbanMemberOption,
		KanbanTask,
		TaskChecklistItem,
		TaskPriority
	} from '#lib/domain/kanban/kanban.types.js';
	import type { NoteSummary } from '#lib/domain/note/note.types.js';
	import type { PageSummary } from '#lib/domain/page/page.types.js';
	import { deleteKanbanTaskCommand, updateKanbanTaskCommand } from '#lib/remote/kanban.remote.js';
	import { previewMarkdown } from '#lib/remote/pages.remote.js';

	interface Props {
		open: boolean;
		task: KanbanTask | null;
		columns: KanbanColumn[];
		members: KanbanMemberOption[];
		pages: PageSummary[];
		notes: NoteSummary[];
		canWrite: boolean;
		onSaved: (task: KanbanTask) => void;
		onDeleted: (taskId: string) => void;
	}

	let {
		open = $bindable(false),
		task,
		columns,
		members,
		pages,
		notes,
		canWrite,
		onSaved,
		onDeleted
	}: Props = $props();

	let loadedTaskId = $state('');
	let title = $state('');
	let columnId = $state('');
	let priority = $state<TaskPriority>('medium');
	let dueDate = $state('');
	let assigneeId = $state('');
	let tags = $state<string[]>([]);
	let description = $state('');
	let checklist = $state<TaskChecklistItem[]>([]);
	let linkedPagePath = $state('');
	let linkedNoteId = $state('');
	let newSubtaskText = $state('');

	let descMode = $state<'write' | 'preview'>('write');
	let previewHtml = $state('');
	let isSaving = $state(false);
	let deleteConfirmOpen = $state(false);

	let progress = $derived(getChecklistProgress(checklist));

	$effect(() => {
		if (!open || !task) return;
		if (task.id === loadedTaskId) return;
		loadedTaskId = task.id;
		title = task.title;
		columnId = task.columnId;
		priority = task.priority;
		dueDate = task.dueDate;
		assigneeId = task.assigneeId;
		tags = [...task.tags];
		description = task.description;
		checklist = task.checklist.map((item) => ({ ...item }));
		linkedPagePath = task.linkedPagePath;
		linkedNoteId = task.linkedNoteId;
		descMode = 'write';
	});

	$effect(() => {
		if (!open) {
			loadedTaskId = '';
		}
	});

	$effect(() => {
		if (descMode !== 'preview') return;
		const source = description;
		let cancelled = false;
		const timer = setTimeout(async () => {
			try {
				const rendered = await previewMarkdown({ content: source });
				if (!cancelled) previewHtml = rendered.html;
			} catch {
				// Ignore transient preview errors
			}
		}, 120);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	});

	function addSubtask() {
		const text = newSubtaskText.trim();
		if (!text) return;
		checklist = [
			...checklist,
			{ id: `sub-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, text, done: false }
		];
		newSubtaskText = '';
	}

	function toggleSubtask(id: string) {
		checklist = checklist.map((item) => (item.id === id ? { ...item, done: !item.done } : item));
	}

	function removeSubtask(id: string) {
		checklist = checklist.filter((item) => item.id !== id);
	}

	async function handleSave(event: SubmitEvent) {
		event.preventDefault();
		if (!task || !canWrite || !title.trim()) return;

		const member = members.find((m) => m.id === assigneeId);
		isSaving = true;
		try {
			const updated = await updateKanbanTaskCommand({
				id: task.id,
				columnId,
				title: title.trim(),
				description,
				priority,
				dueDate,
				tags: $state.snapshot(tags),
				assigneeId: member?.id ?? '',
				assigneeName: member?.name ?? '',
				checklist: $state.snapshot(checklist),
				linkedPagePath,
				linkedNoteId
			});
			toast.success('Task updated');
			onSaved(updated);
			open = false;
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to save task');
		} finally {
			isSaving = false;
		}
	}

	async function handleDelete() {
		if (!task) return;
		isSaving = true;
		try {
			await deleteKanbanTaskCommand({ id: task.id });
			deleteConfirmOpen = false;
			open = false;
			toast.success('Task deleted');
			onDeleted(task.id);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to delete task');
		} finally {
			isSaving = false;
		}
	}
</script>

<Sheet.Root bind:open>
	<Sheet.Content side="right" class="w-full overflow-y-auto sm:max-w-xl">
		{#if task}
			<Sheet.Header>
				<Sheet.Title>Task Details</Sheet.Title>
				<Sheet.Description>
					Created by {task.createdBy} · ID <code class="font-mono text-[11px]">{task.id}</code>
				</Sheet.Description>
			</Sheet.Header>

			<form onsubmit={handleSave} class="mt-4 space-y-4 pb-6">
				<div class="space-y-1.5">
					<Label for="task-title">Title</Label>
					<Input id="task-title" bind:value={title} disabled={!canWrite} required />
				</div>

				<div class="grid gap-3 sm:grid-cols-2">
					<div class="space-y-1.5">
						<Label for="task-col">Column / Status</Label>
						<select
							id="task-col"
							bind:value={columnId}
							disabled={!canWrite}
							class="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs"
						>
							{#each columns as col (col.id)}
								<option value={col.id}>{col.title}</option>
							{/each}
						</select>
					</div>

					<div class="space-y-1.5">
						<Label for="task-priority">Priority</Label>
						<select
							id="task-priority"
							bind:value={priority}
							disabled={!canWrite}
							class="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs"
						>
							<option value="low">Low</option>
							<option value="medium">Medium</option>
							<option value="high">High</option>
							<option value="urgent">Urgent</option>
						</select>
					</div>
				</div>

				<div class="grid gap-3 sm:grid-cols-2">
					<div class="space-y-1.5">
						<Label for="task-due">Due Date</Label>
						<Input id="task-due" type="date" bind:value={dueDate} disabled={!canWrite} />
					</div>

					<div class="space-y-1.5">
						<Label for="task-assignee">Assignee</Label>
						<select
							id="task-assignee"
							bind:value={assigneeId}
							disabled={!canWrite}
							class="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs"
						>
							<option value="">Unassigned</option>
							{#each members as member (member.id)}
								<option value={member.id}>{member.name} ({member.email})</option>
							{/each}
						</select>
					</div>
				</div>

				<div class="space-y-1.5">
					<div class="flex items-center justify-between">
						<Label for="task-desc">Description (Markdown)</Label>
						<div class="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
							<Button
								type="button"
								variant={descMode === 'write' ? 'secondary' : 'ghost'}
								size="sm"
								class="h-6 gap-1 px-2 text-[11px]"
								onclick={() => (descMode = 'write')}
							>
								<Pencil class="size-3" />
								Write
							</Button>
							<Button
								type="button"
								variant={descMode === 'preview' ? 'secondary' : 'ghost'}
								size="sm"
								class="h-6 gap-1 px-2 text-[11px]"
								onclick={() => (descMode = 'preview')}
							>
								<Eye class="size-3" />
								Preview
							</Button>
						</div>
					</div>

					{#if descMode === 'write'}
						<Textarea
							id="task-desc"
							bind:value={description}
							disabled={!canWrite}
							rows={5}
							placeholder="Add specs, acceptance criteria, or [[wiki/page]] links..."
							class="font-mono text-xs"
						/>
					{:else}
						<div class="min-h-[120px] rounded-md border border-border bg-muted/20 p-3">
							{#if description.trim()}
								<MarkdownContent html={previewHtml} />
							{:else}
								<p class="text-xs text-muted-foreground">No description yet.</p>
							{/if}
						</div>
					{/if}
				</div>

				<div class="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
					<div class="flex items-center justify-between">
						<span class="flex items-center gap-1.5 text-xs font-semibold">
							<CheckSquare class="size-3.5 text-emerald-600" />
							Subtasks ({progress.completed}/{progress.total})
						</span>
						{#if progress.total > 0}
							<span class="text-xs text-muted-foreground">{progress.percent}%</span>
						{/if}
					</div>

					{#if checklist.length > 0}
						<div class="space-y-1.5">
							{#each checklist as item (item.id)}
								<div class="flex items-center gap-2 rounded bg-background px-2 py-1.5 text-xs">
									<input
										type="checkbox"
										checked={item.done}
										disabled={!canWrite}
										onchange={() => toggleSubtask(item.id)}
										class="size-3.5 rounded accent-primary"
									/>
									<span class="flex-1 {item.done ? 'text-muted-foreground line-through' : ''}">
										{item.text}
									</span>
									{#if canWrite}
										<button
											type="button"
											onclick={() => removeSubtask(item.id)}
											class="text-muted-foreground hover:text-destructive"
											aria-label="Remove subtask"
										>
											<X class="size-3.5" />
										</button>
									{/if}
								</div>
							{/each}
						</div>
					{/if}

					{#if canWrite}
						<div class="flex gap-1.5">
							<Input
								bind:value={newSubtaskText}
								placeholder="Add a subtask..."
								class="h-8 bg-background text-xs"
								onkeydown={(e) => {
									if (e.key === 'Enter') {
										e.preventDefault();
										addSubtask();
									}
								}}
							/>
							<Button type="button" variant="outline" size="sm" class="h-8 px-2.5" onclick={addSubtask}>
								<Plus class="size-3.5" />
							</Button>
						</div>
					{/if}
				</div>

				<div class="space-y-1.5">
					<Label>Tags</Label>
					{#if canWrite}
						<TagInput bind:tags />
					{:else}
						<p class="text-xs text-muted-foreground">{tags.length ? tags.map((t) => `#${t}`).join(' ') : 'No tags'}</p>
					{/if}
				</div>

				<div class="grid gap-3 sm:grid-cols-2">
					<div class="space-y-1.5">
						<div class="flex items-center justify-between">
							<Label for="task-linked-page">Linked Wiki Page</Label>
							{#if linkedPagePath}
								<a href={`/${linkedPagePath}`} class="inline-flex items-center gap-1 text-[11px] text-primary hover:underline">
									<FileText class="size-3" />
									Open
								</a>
							{/if}
						</div>
						<select
							id="task-linked-page"
							bind:value={linkedPagePath}
							disabled={!canWrite}
							class="flex h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs shadow-xs"
						>
							<option value="">None</option>
							{#each pages as p (p.id)}
								<option value={p.path}>{p.title} (/{p.path})</option>
							{/each}
						</select>
					</div>

					<div class="space-y-1.5">
						<div class="flex items-center justify-between">
							<Label for="task-linked-note">Linked Note</Label>
							{#if linkedNoteId}
								<a
									href={`/_notes?id=${encodeURIComponent(linkedNoteId)}`}
									class="inline-flex items-center gap-1 text-[11px] text-amber-600 hover:underline dark:text-amber-300"
								>
									<StickyNote class="size-3" />
									Open
								</a>
							{/if}
						</div>
						<select
							id="task-linked-note"
							bind:value={linkedNoteId}
							disabled={!canWrite}
							class="flex h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs shadow-xs"
						>
							<option value="">None</option>
							{#each notes as n (n.id)}
								<option value={n.id}>{n.title || 'Untitled Note'}</option>
							{/each}
						</select>
					</div>
				</div>

				{#if canWrite}
					<div class="flex items-center justify-between border-t border-border pt-4">
						<Button
							type="button"
							variant="ghost"
							size="sm"
							class="gap-1.5 text-destructive hover:text-destructive"
							onclick={() => (deleteConfirmOpen = true)}
						>
							<Trash2 class="size-3.5" />
							Delete
						</Button>

						<div class="flex items-center gap-2">
							<Button type="button" variant="outline" size="sm" onclick={() => (open = false)}>
								Cancel
							</Button>
							<Button type="submit" size="sm" class="gap-1.5" disabled={isSaving}>
								<Save class="size-3.5" />
								{isSaving ? 'Saving...' : 'Save Changes'}
							</Button>
						</div>
					</div>
				{/if}
			</form>
		{/if}
	</Sheet.Content>
</Sheet.Root>

<AlertDialog.Root bind:open={deleteConfirmOpen}>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>Delete task "{task?.title}"?</AlertDialog.Title>
			<AlertDialog.Description>
				This permanently removes the task card and its subtasks from this board.
			</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
			<AlertDialog.Action onclick={handleDelete}>Delete Task</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
