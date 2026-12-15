<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { CalendarDays, Plus, StickyNote } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import EmptyState from '#lib/components/shared/EmptyState.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { formatDailyDate } from '#lib/domain/note/note-checklist.js';
	import type { NoteDetail, NoteSummary } from '#lib/domain/note/note.types.js';
	import type { PageSummary } from '#lib/domain/page/page.types.js';
	import {
		createNoteCommand,
		fetchNoteById,
		openDailyNoteCommand
	} from '#lib/remote/notes.remote.js';
	import NoteEditorPane from './NoteEditorPane.svelte';
	import NoteListSidebar from './NoteListSidebar.svelte';

	interface Props {
		notes: NoteSummary[];
		pages: PageSummary[];
		canWriteNotes: boolean;
		canWritePages: boolean;
		canWriteTasks: boolean;
	}

	let { notes, pages, canWriteNotes, canWritePages, canWriteTasks }: Props = $props();

	let selectedId = $state<string | null>(null);
	let selectedDetail = $state<NoteDetail | null>(null);
	let isBusy = $state(false);
	let handledDailyParam = $state(false);

	let urlNoteId = $derived(page.url.searchParams.get('id'));
	let urlDailyFlag = $derived(page.url.searchParams.get('daily') === '1');

	async function loadDetail(noteId: string) {
		selectedId = noteId;
		selectedDetail = null;
		try {
			const detail = await fetchNoteById(noteId);
			if (selectedId === noteId) selectedDetail = detail;
		} catch {
			if (selectedId === noteId) toast.error('Could not open this note');
		}
	}

	function selectNote(noteId: string) {
		void goto(`/_notes?id=${encodeURIComponent(noteId)}`, { replaceState: true });
	}

	async function handleQuickCreate(title: string) {
		isBusy = true;
		try {
			const created = await createNoteCommand({
				title,
				content: '',
				tags: [],
				color: 'default',
				isPinned: false,
				linkedPagePath: ''
			});
			toast.success(`Created "${created.title}"`);
			await goto(`/_notes?id=${encodeURIComponent(created.id)}`, {
				replaceState: true
			});
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to create note');
		} finally {
			isBusy = false;
		}
	}

	async function handleOpenDailyNote() {
		isBusy = true;
		try {
			const result = await openDailyNoteCommand({ date: formatDailyDate() });
			toast.success(result.created ? "Created today's Daily Note" : "Opened today's Daily Note");
			await goto(`/_notes?id=${encodeURIComponent(result.note.id)}`, {
				replaceState: true
			});
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to open Daily Note');
		} finally {
			isBusy = false;
		}
	}

	$effect(() => {
		if (urlDailyFlag && !handledDailyParam && canWriteNotes) {
			handledDailyParam = true;
			void handleOpenDailyNote();
			return;
		}

		if (!urlDailyFlag) handledDailyParam = false;
		if (urlNoteId && urlNoteId !== selectedId) {
			void loadDetail(urlNoteId);
			return;
		}

		if (!selectedId && notes.length > 0) {
			const firstActive = notes.find((n) => !n.isArchived) ?? notes[0];
			if (firstActive) void loadDetail(firstActive.id);
		}
	});
</script>

<div class="grid min-h-[calc(100vh-13.5rem)] gap-4 lg:grid-cols-[310px_1fr]">
	<NoteListSidebar
		{notes}
		{selectedId}
		canWrite={canWriteNotes}
		{isBusy}
		onSelect={selectNote}
		onQuickCreate={handleQuickCreate}
		onOpenDailyNote={handleOpenDailyNote}
	/>

	<div class="min-w-0">
		{#if selectedDetail}
			<NoteEditorPane
				note={selectedDetail}
				{pages}
				{canWriteNotes}
				{canWritePages}
				{canWriteTasks}
				onUpdated={(updated) => {
					if (updated.id === selectedId) selectedDetail = updated;
				}}
				onDeleted={(deletedId) => {
					if (selectedId === deletedId) {
						selectedDetail = null;
						void goto('/_notes', { replaceState: true }).then(() => selectedId = null);
					}
				}}
			/>
		{:else}
			<div class="flex h-full items-center justify-center rounded-xl border border-dashed border-border bg-card/50 p-6">
				<EmptyState
					icon={StickyNote}
					title={notes.length === 0
						? 'No notes in this workspace yet'
						: 'Select a note to view or edit'}
					description="Capture quick thoughts, meeting minutes, or open today's Daily Note to get started."
				>
					{#snippet action()}
						{#if canWriteNotes}
							<div class="flex flex-wrap justify-center gap-2">
								<Button size="sm" class="gap-1.5" onclick={() => handleQuickCreate('Quick Note')}>
									<Plus class="size-4" />
									New Note
								</Button>
								<Button variant="outline" size="sm" class="gap-1.5" onclick={handleOpenDailyNote}>
									<CalendarDays class="size-4" />
									Today's Daily Note
								</Button>
							</div>
						{/if}
					{/snippet}
				</EmptyState>
			</div>
		{/if}
	</div>
</div>
