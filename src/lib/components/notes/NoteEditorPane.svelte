<script lang="ts">
	import {
		Archive,
		ArchiveRestore,
		ArrowUpRight,
		CheckSquare,
		Columns2,
		Copy,
		Eye,
		FileText,
		Kanban,
		Pencil,
		Pin,
		PinOff,
		Save,
		Trash2
	} from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import EditorToolbar, { type FormatInsertion } from '#lib/components/editor/EditorToolbar.svelte';
	import TagInput from '#lib/components/editor/TagInput.svelte';
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import MarkdownContent from '#lib/components/wiki/MarkdownContent.svelte';
	import { formatRelativeDate } from '#lib/domain/format.js';
	import { parseMarkdownChecklists } from '#lib/domain/note/note-checklist.js';
	import { NOTE_COLORS, type NoteColor, type NoteDetail } from '#lib/domain/note/note.types.js';
	import type { PageSummary } from '#lib/domain/page/page.types.js';
	import {
		deleteNoteCommand,
		toggleNoteArchiveCommand,
		toggleNoteChecklistCommand,
		toggleNotePinCommand,
		updateNoteCommand
	} from '#lib/remote/notes.remote.js';
	import { previewMarkdown } from '#lib/remote/pages.remote.js';
	import ExtractTaskDialog from './ExtractTaskDialog.svelte';
	import PromoteNoteDialog from './PromoteNoteDialog.svelte';

	interface Props {
		note: NoteDetail;
		pages: PageSummary[];
		canWriteNotes: boolean;
		canWritePages: boolean;
		canWriteTasks: boolean;
		onUpdated: (updated: NoteDetail) => void;
		onDeleted: (deletedId: string) => void;
	}

	let {
		note,
		pages,
		canWriteNotes,
		canWritePages,
		canWriteTasks,
		onUpdated,
		onDeleted
	}: Props = $props();

	let loadedNoteId = $state('');
	let title = $state('');
	let content = $state('');
	let tags = $state<string[]>([]);
	let color = $state<NoteColor>('default');
	let linkedPagePath = $state('');

	let viewMode = $state<'write' | 'split' | 'preview'>('split');
	let previewHtml = $state('');
	let isSaving = $state(false);
	let deleteConfirmOpen = $state(false);
	let promoteOpen = $state(false);
	let extractOpen = $state(false);
	let extractTitle = $state('');
	let extractDescription = $state('');
	let textareaEl = $state<HTMLTextAreaElement | null>(null);

	const colorDots: Record<NoteColor, { label: string; dot: string }> = {
		default: { label: 'Neutral', dot: 'bg-zinc-400' },
		amber: { label: 'Amber', dot: 'bg-amber-500' },
		emerald: { label: 'Emerald', dot: 'bg-emerald-500' },
		sky: { label: 'Sky', dot: 'bg-sky-500' },
		violet: { label: 'Violet', dot: 'bg-violet-500' },
		rose: { label: 'Rose', dot: 'bg-rose-500' }
	};

	$effect(() => {
		if (note.id === loadedNoteId) return;
		loadedNoteId = note.id;
		title = note.title;
		content = note.content;
		tags = [...note.tags];
		color = note.color;
		linkedPagePath = note.linkedPagePath;
		previewHtml = note.renderedHtml;
	});

	let isDirty = $derived(
		title !== note.title ||
			content !== note.content ||
			color !== note.color ||
			linkedPagePath !== note.linkedPagePath ||
			tags.join('|') !== note.tags.join('|')
	);

	let liveChecklist = $derived(parseMarkdownChecklists(content));

	$effect(() => {
		if (viewMode === 'write') return;
		const source = content;
		let cancelled = false;
		const timer = setTimeout(async () => {
			try {
				const rendered = await previewMarkdown({ content: source });
				if (!cancelled) previewHtml = rendered.html;
			} catch {
				// Ignore transient preview errors
			}
		}, 180);

		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	});

	async function handleSave() {
		if (!canWriteNotes || isSaving) return false;
		isSaving = true;
		try {
			const updated = await updateNoteCommand({
				id: note.id,
				title: title.trim() || 'Untitled Note',
				content,
				tags: $state.snapshot(tags),
				color,
				linkedPagePath
			});
			previewHtml = updated.renderedHtml;
			onUpdated(updated);
			toast.success('Note saved');
			return true;
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to save note');
			return false;
		} finally {
			isSaving = false;
		}
	}

	async function handleTogglePin() {
		if (!canWriteNotes) return;
		try {
			const updated = await toggleNotePinCommand({ id: note.id, value: !note.isPinned });
			onUpdated(updated);
			toast.success(updated.isPinned ? 'Note pinned' : 'Note unpinned');
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to update pin state');
		}
	}

	async function handleToggleArchive() {
		if (!canWriteNotes) return;
		try {
			const updated = await toggleNoteArchiveCommand({ id: note.id, value: !note.isArchived });
			onUpdated(updated);
			toast.success(updated.isArchived ? 'Note archived' : 'Note restored');
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to update archive state');
		}
	}

	async function handleToggleChecklist(lineIndex: number) {
		if (!canWriteNotes) return;
		if (isDirty && !(await handleSave())) return;
		try {
			const updated = await toggleNoteChecklistCommand({ id: note.id, lineIndex });
			content = updated.content;
			previewHtml = updated.renderedHtml;
			onUpdated(updated);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to toggle checklist item');
		}
	}

	async function handleDelete() {
		try {
			await deleteNoteCommand({ id: note.id });
			deleteConfirmOpen = false;
			toast.success('Note deleted');
			onDeleted(note.id);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to delete note');
		}
	}

	async function copyEmbedBlock() {
		try {
			await navigator.clipboard.writeText(`\`\`\`note\n${note.id}\n\`\`\``);
			toast.success('Copied Markdown note embed block');
		} catch {
			toast.error('Clipboard copy unavailable in this environment');
		}
	}

	function openExtractDialog(taskTitle: string, taskDesc = '') {
		extractTitle = taskTitle;
		extractDescription = taskDesc;
		extractOpen = true;
	}

	function handleToolbarInsert(insertion: FormatInsertion) {
		const el = textareaEl;
		const suffix = insertion.suffix ?? '';
		const placeholder = insertion.placeholder ?? '';
		if (!el) {
			content = `${content}\n${insertion.prefix}${placeholder}${suffix}`;
			return;
		}
		const start = el.selectionStart ?? content.length;
		const end = el.selectionEnd ?? content.length;
		const selected = content.slice(start, end) || placeholder;
		content = `${content.slice(0, start)}${insertion.prefix}${selected}${suffix}${content.slice(end)}`;
		requestAnimationFrame(() => {
			el.focus();
			const cursor = start + insertion.prefix.length + selected.length;
			el.setSelectionRange(cursor, cursor);
		});
	}

	function handleKeydown(event: KeyboardEvent) {
		if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
			event.preventDefault();
			void handleSave();
		}
	}
</script>

<svelte:window onkeydown={handleKeydown} />

<div class="flex h-full flex-col rounded-xl border border-border bg-card">
	<div class="flex flex-wrap items-center gap-2 border-b border-border p-3">
		<Input
			bind:value={title}
			placeholder="Note title..."
			disabled={!canWriteNotes}
			class="h-9 min-w-[200px] flex-1 border-transparent bg-transparent px-2 text-lg font-semibold shadow-none focus-visible:border-input focus-visible:bg-background"
		/>

		<div class="flex flex-wrap items-center gap-1">
			{#if canWriteNotes}
				<div class="mr-1 flex items-center gap-1 rounded-md border border-border px-1.5 py-1">
					{#each NOTE_COLORS as swatch (swatch)}
						<button
							type="button"
							title={colorDots[swatch].label}
							aria-label={`Set color ${colorDots[swatch].label}`}
							onclick={() => (color = swatch)}
							class="size-3.5 rounded-full transition-transform {colorDots[swatch].dot} {color ===
							swatch
								? 'scale-110 ring-2 ring-foreground ring-offset-1 ring-offset-background'
								: 'opacity-65 hover:opacity-100'}"
						></button>
					{/each}
				</div>

				<Button
					type="button"
					variant="ghost"
					size="icon"
					class="size-8"
					onclick={handleTogglePin}
					title={note.isPinned ? 'Unpin note' : 'Pin note'}
					aria-label={note.isPinned ? 'Unpin note' : 'Pin note'}
				>
					{#if note.isPinned}
						<PinOff class="size-4 text-amber-500" />
					{:else}
						<Pin class="size-4" />
					{/if}
				</Button>

				<Button
					type="button"
					variant="ghost"
					size="icon"
					class="size-8"
					onclick={handleToggleArchive}
					title={note.isArchived ? 'Restore from archive' : 'Archive note'}
					aria-label={note.isArchived ? 'Restore note' : 'Archive note'}
				>
					{#if note.isArchived}
						<ArchiveRestore class="size-4" />
					{:else}
						<Archive class="size-4" />
					{/if}
				</Button>
			{/if}

			<Button
				type="button"
				variant="ghost"
				size="icon"
				class="size-8"
				onclick={copyEmbedBlock}
				title="Copy Markdown embed"
				aria-label="Copy Markdown embed"
			>
				<Copy class="size-4" />
			</Button>

			{#if canWriteTasks}
				<Button
					type="button"
					variant="outline"
					size="sm"
					class="h-8 gap-1 text-xs"
					onclick={() => openExtractDialog(title.trim() || 'Follow up', content.slice(0, 500))}
				>
					<Kanban class="size-3.5" />
					<span class="hidden sm:inline">To Kanban</span>
				</Button>
			{/if}

			{#if canWriteNotes && canWritePages}
				<Button
					type="button"
					variant="outline"
					size="sm"
					class="h-8 gap-1 text-xs"
					onclick={() => (promoteOpen = true)}
				>
					<ArrowUpRight class="size-3.5" />
					<span class="hidden sm:inline">To Wiki</span>
				</Button>
			{/if}

			{#if canWriteNotes}
				<Button
					type="button"
					size="sm"
					class="h-8 gap-1.5 text-xs"
					disabled={isSaving || !isDirty}
					onclick={handleSave}
				>
					<Save class="size-3.5" />
					<span>{isSaving ? 'Saving...' : isDirty ? 'Save' : 'Saved'}</span>
				</Button>

				<Button
					type="button"
					variant="ghost"
					size="icon"
					class="size-8 text-muted-foreground hover:text-destructive"
					onclick={() => (deleteConfirmOpen = true)}
					title="Delete note"
					aria-label="Delete note"
				>
					<Trash2 class="size-4" />
				</Button>
			{/if}
		</div>
	</div>

	<div class="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-3 py-2 text-xs">
		<div class="flex flex-wrap items-center gap-2">
			{#if note.isDaily}
				<Badge variant="secondary" class="text-[11px]">Daily · {note.dailyDate}</Badge>
			{/if}
			<span class="text-muted-foreground">Updated {formatRelativeDate(note.updatedAt)}</span>
			{#if linkedPagePath}
				<a
					href={`/${linkedPagePath}`}
					class="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-0.5 font-mono text-[11px] text-primary hover:underline"
				>
					<FileText class="size-3" />
					/{linkedPagePath}
				</a>
			{/if}
		</div>

		<div class="inline-flex rounded-md border border-border bg-background p-0.5">
			<Button
				type="button"
				variant={viewMode === 'write' ? 'secondary' : 'ghost'}
				size="sm"
				class="h-6 gap-1 px-2 text-[11px]"
				onclick={() => (viewMode = 'write')}
			>
				<Pencil class="size-3" />
				Write
			</Button>
			<Button
				type="button"
				variant={viewMode === 'split' ? 'secondary' : 'ghost'}
				size="sm"
				class="h-6 gap-1 px-2 text-[11px]"
				onclick={() => (viewMode = 'split')}
			>
				<Columns2 class="size-3" />
				Split
			</Button>
			<Button
				type="button"
				variant={viewMode === 'preview' ? 'secondary' : 'ghost'}
				size="sm"
				class="h-6 gap-1 px-2 text-[11px]"
				onclick={() => (viewMode = 'preview')}
			>
				<Eye class="size-3" />
				Preview
			</Button>
		</div>
	</div>

	{#if liveChecklist.total > 0}
		<div class="border-b border-border bg-muted/15 px-3 py-2">
			<div class="mb-1.5 flex items-center justify-between text-xs">
				<span class="flex items-center gap-1.5 font-medium text-foreground">
					<CheckSquare class="size-3.5 text-emerald-600" />
					Interactive Checklist ({liveChecklist.completed}/{liveChecklist.total})
				</span>
			</div>
			<div class="flex flex-wrap gap-1.5">
				{#each liveChecklist.items as item (`${item.lineIndex}-${item.text}`)}
					<div
						class="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-xs"
					>
						<input
							type="checkbox"
							checked={item.checked}
							disabled={!canWriteNotes}
							onchange={() => handleToggleChecklist(item.lineIndex)}
							class="size-3.5 cursor-pointer rounded accent-primary"
						/>
						<span class={item.checked ? 'text-muted-foreground line-through' : 'text-foreground'}>
							{item.text}
						</span>
						{#if canWriteTasks && !item.checked}
							<button
								type="button"
								onclick={() => openExtractDialog(item.text, `From note: ${title}`)}
								class="ml-1 rounded px-1 py-0.5 text-[10px] font-medium text-primary hover:bg-primary/10"
								title="Create Kanban task from checklist item"
							>
								→ Task
							</button>
						{/if}
					</div>
				{/each}
			</div>
		</div>
	{/if}

	<div class="min-h-0 flex-1 overflow-y-auto p-3">
		<div class="grid h-full gap-3 {viewMode === 'split' ? 'lg:grid-cols-2' : 'grid-cols-1'}">
			{#if viewMode !== 'preview'}
				<div class="flex min-h-[360px] flex-col">
					{#if canWriteNotes}
						<EditorToolbar onInsert={handleToolbarInsert} />
					{/if}
					<Textarea
						bind:ref={textareaEl}
						bind:value={content}
						disabled={!canWriteNotes}
						placeholder="Write Markdown notes, - [ ] checklists, or [[wiki/links]]... (Ctrl+S to save)"
						class="min-h-[320px] flex-1 resize-none font-mono text-sm {canWriteNotes
							? 'rounded-t-none'
							: ''}"
					/>
				</div>
			{/if}

			{#if viewMode !== 'write'}
				<div class="min-h-[360px] overflow-y-auto rounded-lg border border-border bg-background p-4">
					{#if content.trim().length === 0}
						<p class="text-sm text-muted-foreground">Start writing to see live Markdown preview.</p>
					{:else}
						<MarkdownContent html={previewHtml} />
					{/if}
				</div>
			{/if}
		</div>
	</div>

	<div class="grid gap-3 border-t border-border bg-muted/20 p-3 sm:grid-cols-2">
		<div class="space-y-1">
			<p class="text-[11px] font-medium text-muted-foreground">Tags</p>
			{#if canWriteNotes}
				<TagInput bind:tags />
			{:else if tags.length > 0}
				<div class="flex flex-wrap gap-1">
					{#each tags as tag (tag)}
						<Badge variant="secondary" class="text-[11px]">#{tag}</Badge>
					{/each}
				</div>
			{:else}
				<p class="text-xs text-muted-foreground">No tags</p>
			{/if}
		</div>

		<div class="space-y-1">
			<label for="note-linked-page" class="text-[11px] font-medium text-muted-foreground">
				Linked Wiki Page
			</label>
			<select
				id="note-linked-page"
				bind:value={linkedPagePath}
				disabled={!canWriteNotes}
				class="flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs shadow-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
			>
				<option value="">None</option>
				{#each pages as pageItem (pageItem.id)}
					<option value={pageItem.path}>{pageItem.title} (/{pageItem.path})</option>
				{/each}
			</select>
		</div>
	</div>
</div>

<PromoteNoteDialog bind:open={promoteOpen} {note} />

<ExtractTaskDialog
	bind:open={extractOpen}
	noteId={note.id}
	defaultTitle={extractTitle}
	defaultDescription={extractDescription}
/>

<AlertDialog.Root bind:open={deleteConfirmOpen}>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>Delete note "{note.title || 'Untitled Note'}"?</AlertDialog.Title>
			<AlertDialog.Description>
				This action permanently removes the note from this workspace and cannot be undone.
			</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
			<AlertDialog.Action onclick={handleDelete}>Delete Note</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
