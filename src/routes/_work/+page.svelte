<script lang="ts">
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';
	import { ArrowUpRight, Bookmark, CalendarDays, Check, Circle, Plus, RefreshCw, Sunrise } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import AskWorkspace from '#lib/components/work/AskWorkspace.svelte';
	import SourceList from '#lib/components/work/SourceList.svelte';
	import TaskComposer from '#lib/components/work/TaskComposer.svelte';
	import { hasPermission } from '#lib/domain/rbac/rbac.policy.js';
	import { formatDailyDate } from '#lib/domain/note/note-checklist.js';
	import type { WorkSource, WorkTask } from '#lib/domain/work/work.js';
	import { fetchAuthSession } from '#lib/remote/auth.remote.js';
	import { fetchKanbanAssignees, fetchKanbanBoards, moveKanbanTaskCommand } from '#lib/remote/kanban.remote.js';
	import { openDailyNoteCommand } from '#lib/remote/notes.remote.js';
	import { fetchSavedQuestions, fetchWorkBrief } from '#lib/remote/work.remote.js';

	let date = $state(formatDailyDate());
	let mine = $state(false);
	let askPanel: AskWorkspace;
	let source = $state<WorkSource | null>(null);
	let composing = $state(false);
	let busyTask = $state('');
	let refreshing = $state(false);
	let opening = $state(false);

	const titleDate = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
	const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

	onMount(() => {
		// Recheck the viewer's calendar day after sleep and across midnight.
		const timer = setInterval(() => {
			if (date !== formatDailyDate()) void refresh();
		}, 60000);
		return () => clearInterval(timer);
	});

	async function refresh() {
		date = formatDailyDate();
		refreshing = true;
		askPanel?.clearAnswer();
		try {
			await fetchWorkBrief({ date, mine }).refresh();
		} catch {
			toast.error('Could not refresh the brief. Try again.');
		} finally {
			refreshing = false;
		}
	}

	function newTask(link: WorkSource | null = null) {
		source = link;
		composing = true;
	}

	async function openNote() {
		opening = true;
		try {
			const { note } = await openDailyNoteCommand({ date });
			await goto('/_notes?id=' + encodeURIComponent(note.id));
		} catch {
			toast.error('Could not open the daily note. Check your edit access.');
		} finally {
			opening = false;
		}
	}

	async function complete(task: WorkTask, undo = false) {
		if (!task.doneColumnId || busyTask) return;
		busyTask = task.id;
		try {
			await moveKanbanTaskCommand({
				id: task.id, targetColumnId: undo ? task.columnId : task.doneColumnId,
				targetIndex: undo ? task.position : 0
			});
			await refresh();
			if (!undo) toast.success('Task completed', { action: { label: 'Undo', onClick: () => void complete(task, true) } });
		} catch {
			toast.error('Could not move the task. Refresh to check its board.');
		} finally {
			busyTask = '';
		}
	}
</script>

<svelte:head><title>Daily brief · Lolobase</title></svelte:head>

<AsyncBoundary>
	{@const session = await fetchAuthSession()}
	{@const canEdit = session.isPassphraseUnlocked && hasPermission(session.role, 'tasks:write')}
	{@const canNote = session.isPassphraseUnlocked && hasPermission(session.role, 'notes:write')}
	{@const saved = await fetchSavedQuestions()}
	<div class="brief mx-auto max-w-5xl space-y-6 pt-1 sm:pt-3">
		<div class="flex flex-wrap items-center justify-between gap-4">
			<div>
				<h1 class="text-3xl font-semibold tracking-tight">Daily brief</h1>
				<p class="mt-1 flex items-center gap-2 text-sm text-muted-foreground">
					<Sunrise class="size-4 text-amber-700 dark:text-amber-400" />
					<time datetime={date}>{titleDate.format(new Date(date))}</time>
				</p>
			</div>
			<div class="flex items-center gap-2">
				<Button variant="ghost" size="icon-sm" aria-label="Refresh brief" disabled={refreshing} onclick={refresh}>
					<RefreshCw class={refreshing ? 'motion-safe:animate-spin' : ''} />
				</Button>
				{#if canNote}
					<Button size="sm" variant="outline" onclick={openNote} disabled={opening}>
						<CalendarDays /> Daily note
					</Button>
				{/if}
				{#if canEdit}
					<Button size="sm" onclick={() => newTask()}><Plus /> New task</Button>
				{/if}
			</div>
		</div>

		<AskWorkspace bind:this={askPanel} {date} {saved} createTask={canEdit ? newTask : undefined} />

		<AsyncBoundary>
			{@const brief = await fetchWorkBrief({ date, mine })}
			<div class="grid min-w-0 gap-8 md:grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)] md:gap-10">
				<div class="min-w-0 space-y-8">
					<section aria-label="Task priorities">
						<div class="flex flex-wrap items-center justify-between gap-2">
							<h2>Priorities</h2>
							<div class="inline-flex gap-1 rounded-lg bg-muted p-1" role="group" aria-label="Task assignment">
								{#each [false, true] as personal (personal)}
									<button
										class="rounded-md px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
										aria-pressed={mine === personal}
										onclick={() => mine = personal}
									>{personal ? 'Assigned to me' : 'Team'}</button>
								{/each}
							</div>
						</div>
						{#if brief.open}
							<p class="mt-2 mb-3 text-sm text-muted-foreground tabular-nums">
								{brief.open} open · {brief.today} due today
								{#if brief.overdue}<span class="text-red-700 dark:text-red-400"> · {brief.overdue} overdue</span>{/if}
							</p>
							<ul class="divide-y border-y">
								{#each brief.tasks as task (task.id)}
									{@const late = task.dueDate && task.dueDate < date}
									<li class="flex items-start gap-2 py-3">
										{#if canEdit && task.doneColumnId}
											<button
												class="group -ml-1 grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground hover:text-emerald-700 dark:hover:text-emerald-400"
												aria-label={'Complete ' + task.title} disabled={Boolean(busyTask)} onclick={() => complete(task)}
											>
												{#if busyTask === task.id}
													<RefreshCw class="size-4 motion-safe:animate-spin" />
												{:else}
													<Circle class="size-5 group-hover:hidden" /><Check class="hidden size-5 group-hover:block" />
												{/if}
											</button>
										{/if}
										<a href={task.href} class="group flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-1 pt-1">
											<span class="min-w-0 flex-1 basis-48">
												<span class="text-sm font-medium underline-offset-4 group-hover:underline">{task.title}</span>
												<span class="mt-0.5 block text-xs text-muted-foreground">
													{task.assignee} · {task.detail}
												</span>
											</span>
											<span class="shrink-0 text-right text-xs">
												{#if task.priority === 'urgent' || task.priority === 'high'}
													<span class="mr-1.5 font-medium capitalize">{task.priority}</span>
												{/if}
												{#if task.dueDate}
													<time class={late ? 'text-red-700 dark:text-red-400' : 'text-muted-foreground'} datetime={task.dueDate}>
														{late ? 'Overdue · ' : ''}{task.dueDate === date ? 'Due today' : shortDate.format(new Date(task.dueDate))}
													</time>
												{/if}
											</span>
										</a>
									</li>
								{/each}
							</ul>
							{#if brief.open > brief.tasks.length}
								<p class="mt-2 text-xs text-muted-foreground">Showing the first {brief.tasks.length} priorities</p>
							{/if}
						{:else}
							<div class="mt-3 border-y py-5 text-sm">
								<p class="font-medium">{mine ? 'No open tasks assigned to you.' : 'No open tasks on your boards.'}</p>
								{#if canEdit}
									<button class="mt-2 text-muted-foreground underline underline-offset-4 hover:text-foreground" onclick={() => newTask()}>Add a task</button>
								{/if}
							</div>
						{/if}
					</section>
					<section>
						<div class="mb-2 flex items-center justify-between">
							<h2>Recent changes</h2>
							<Button href="/_search" variant="ghost" size="sm">Search <ArrowUpRight /></Button>
						</div>
						{#if brief.recent.length}<SourceList sources={brief.recent} timestamps />
						{:else}<p class="text-sm text-muted-foreground">New pages, notes and tasks will appear here.</p>{/if}
					</section>
				</div>
				<aside class="min-w-0 space-y-7 md:border-l md:pl-7">
					{#if saved.length}
						<section>
							<h2>Saved questions</h2>
							{#each saved as question (question)}
								<button class="flex w-full items-start gap-2 py-2 text-left text-sm underline-offset-4 hover:underline" onclick={() => askPanel.ask(question)}>
									<Bookmark class="mt-0.5 size-4 shrink-0 text-muted-foreground" />{question}
								</button>
							{/each}
						</section>
					{/if}
					<section>
						<div class="mb-2 flex items-center justify-between">
							<h2>Pending reviews</h2>
							<Button href="/_approvals" variant="ghost" size="icon-sm" aria-label="Open approvals"><ArrowUpRight /></Button>
						</div>
						{#if brief.reviews.length}<SourceList sources={brief.reviews} />
						{:else}<p class="text-sm text-muted-foreground">No edits awaiting review.</p>{/if}
					</section>
					{#if hasPermission(session.role, 'comments:read')}
						<section>
							<h2 class="mb-2">Open discussions</h2>
							{#if brief.discussions.length}<SourceList sources={brief.discussions} />
							{:else}<p class="text-sm text-muted-foreground">No unresolved threads.</p>{/if}
						</section>
					{/if}
					{#if brief.pinned.length}
						<section>
							<h2 class="mb-2">Pinned in this workspace</h2>
							<SourceList sources={brief.pinned} />
						</section>
					{/if}
				</aside>
			</div>
		</AsyncBoundary>
	</div>
	{#if canEdit && session.user}
		<Dialog.Root bind:open={composing}>
			<Dialog.Content class="max-h-[90dvh] overflow-y-auto">
				<Dialog.Header>
					<Dialog.Title>{source ? 'Create follow-up' : 'New task'}</Dialog.Title>
					<Dialog.Description>Choose a board and an owner for this task.</Dialog.Description>
				</Dialog.Header>
				{#if composing}
					<AsyncBoundary>
						{@const boards = await fetchKanbanBoards()}
						{@const members = await fetchKanbanAssignees()}
						<TaskComposer {boards} {members} {source} userId={session.user.id}
							cancel={() => composing = false}
							created={() => { composing = false; mine = false; void refresh(); }} />
					</AsyncBoundary>
				{/if}
			</Dialog.Content>
		</Dialog.Root>
	{/if}
</AsyncBoundary>

<style>
	.brief { overflow-wrap: anywhere; }
	h2 { font-size: 1.0625rem; font-weight: 600; letter-spacing: -.018em; }
	.brief :global(button:not(:disabled)) { cursor: pointer; }
	.brief :global(:is(button, a):focus-visible) { outline: 2px solid var(--foreground); outline-offset: 3px; }
</style>
