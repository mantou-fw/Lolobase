<script lang="ts">
	import {
		Archive,
		CalendarDays,
		CheckSquare,
		Pin,
		Plus,
		Search,
		StickyNote
	} from '@lucide/svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { ScrollArea } from '#lib/components/ui/scroll-area/index.js';
	import { formatRelativeDate } from '#lib/domain/format.js';
	import type { NoteColor, NoteSummary } from '#lib/domain/note/note.types.js';

	type NoteViewFilter = 'active' | 'pinned' | 'daily' | 'archived';

	interface Props {
		notes: NoteSummary[];
		selectedId: string | null;
		canWrite: boolean;
		isBusy: boolean;
		onSelect: (noteId: string) => void;
		onQuickCreate: (title: string) => void;
		onOpenDailyNote: () => void;
	}

	let {
		notes,
		selectedId,
		canWrite,
		isBusy,
		onSelect,
		onQuickCreate,
		onOpenDailyNote
	}: Props = $props();

	let viewFilter = $state<NoteViewFilter>('active');
	let searchQuery = $state('');
	let selectedTag = $state('');
	let quickTitle = $state('');

	const colorAccentMap: Record<NoteColor, string> = {
		default: 'border-l-border',
		amber: 'border-l-amber-500',
		emerald: 'border-l-emerald-500',
		sky: 'border-l-sky-500',
		violet: 'border-l-violet-500',
		rose: 'border-l-rose-500'
	};

	let allTags = $derived.by(() => {
		const counts = new Map<string, number>();
		for (const note of notes) {
			if (note.isArchived && viewFilter !== 'archived') continue;
			for (const tag of note.tags) {
				counts.set(tag, (counts.get(tag) ?? 0) + 1);
			}
		}
		return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
	});

	let filteredNotes = $derived.by(() => {
		const q = searchQuery.trim().toLowerCase();
		return notes.filter((note) => {
			if (viewFilter === 'active' && note.isArchived) return false;
			if (viewFilter === 'pinned' && (!note.isPinned || note.isArchived)) return false;
			if (viewFilter === 'daily' && (!note.isDaily || note.isArchived)) return false;
			if (viewFilter === 'archived' && !note.isArchived) return false;
			if (selectedTag && !note.tags.includes(selectedTag)) return false;
			if (q) {
				const haystack = `${note.title}\n${note.excerpt}\n${note.tags.join(' ')}`.toLowerCase();
				if (!haystack.includes(q)) return false;
			}
			return true;
		});
	});

	let counts = $derived({
		active: notes.filter((n) => !n.isArchived).length,
		pinned: notes.filter((n) => n.isPinned && !n.isArchived).length,
		daily: notes.filter((n) => n.isDaily && !n.isArchived).length,
		archived: notes.filter((n) => n.isArchived).length
	});

	function submitQuickCapture(event: SubmitEvent) {
		event.preventDefault();
		if (!canWrite) return;
		const title = quickTitle.trim() || 'Untitled Note';
		quickTitle = '';
		onQuickCreate(title);
	}
</script>

<div class="flex h-full flex-col rounded-xl border border-border bg-card">
	<div class="space-y-2.5 border-b border-border p-3">
		{#if canWrite}
			<form onsubmit={submitQuickCapture} class="flex gap-1.5">
				<Input
					bind:value={quickTitle}
					placeholder="Quick capture note..."
					class="h-8 text-xs"
					disabled={isBusy}
				/>
				<Button
					type="submit"
					size="icon"
					class="size-8 shrink-0"
					disabled={isBusy}
					title="Create Note"
					aria-label="Create note"
				>
					<Plus class="size-4" />
				</Button>
			</form>

			<Button
				type="button"
				variant="outline"
				size="sm"
				class="h-8 w-full justify-start gap-2 text-xs"
				disabled={isBusy}
				onclick={onOpenDailyNote}
			>
				<CalendarDays class="size-3.5 text-sky-500" />
				<span>Today's Daily Note</span>
			</Button>
		{/if}

		<div class="relative">
			<Search class="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
			<Input bind:value={searchQuery} placeholder="Filter notes..." class="h-8 pl-8 text-xs" />
		</div>

		<div class="grid grid-cols-4 gap-1 rounded-md bg-muted/50 p-0.5 text-[11px]">
			<button
				type="button"
				onclick={() => (viewFilter = 'active')}
				class="rounded px-1.5 py-1 font-medium transition-colors {viewFilter === 'active'
					? 'bg-background text-foreground shadow-xs'
					: 'text-muted-foreground hover:text-foreground'}"
			>
				All ({counts.active})
			</button>
			<button
				type="button"
				onclick={() => (viewFilter = 'pinned')}
				class="rounded px-1.5 py-1 font-medium transition-colors {viewFilter === 'pinned'
					? 'bg-background text-foreground shadow-xs'
					: 'text-muted-foreground hover:text-foreground'}"
			>
				Pin ({counts.pinned})
			</button>
			<button
				type="button"
				onclick={() => (viewFilter = 'daily')}
				class="rounded px-1.5 py-1 font-medium transition-colors {viewFilter === 'daily'
					? 'bg-background text-foreground shadow-xs'
					: 'text-muted-foreground hover:text-foreground'}"
			>
				Daily ({counts.daily})
			</button>
			<button
				type="button"
				onclick={() => (viewFilter = 'archived')}
				class="rounded px-1.5 py-1 font-medium transition-colors {viewFilter === 'archived'
					? 'bg-background text-foreground shadow-xs'
					: 'text-muted-foreground hover:text-foreground'}"
			>
				Arc ({counts.archived})
			</button>
		</div>

		{#if allTags.length > 0}
			<div class="flex flex-wrap gap-1">
				{#if selectedTag}
					<button type="button" onclick={() => (selectedTag = '')}>
						<Badge variant="secondary" class="h-5 cursor-pointer px-1.5 text-[10px]">
							All tags ×
						</Badge>
					</button>
				{/if}
				{#each allTags.slice(0, 8) as [tag, count] (tag)}
					<button type="button" onclick={() => (selectedTag = selectedTag === tag ? '' : tag)}>
						<Badge
							variant={selectedTag === tag ? 'default' : 'outline'}
							class="h-5 cursor-pointer px-1.5 text-[10px]"
						>
							#{tag} ({count})
						</Badge>
					</button>
				{/each}
			</div>
		{/if}
	</div>

	<ScrollArea class="min-h-0 flex-1 p-2">
		{#if filteredNotes.length === 0}
			<div class="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center text-xs text-muted-foreground">
				<StickyNote class="size-6 opacity-50" />
				<p>No notes match the current filter.</p>
			</div>
		{:else}
			<div class="space-y-1.5">
				{#each filteredNotes as note (note.id)}
					{@const active = note.id === selectedId}
					<button
						type="button"
						onclick={() => onSelect(note.id)}
						class="w-full rounded-lg border border-l-4 p-2.5 text-left transition-colors {colorAccentMap[
							note.color
						]} {active
							? 'border-primary/50 bg-accent/60'
							: 'border-border bg-background hover:bg-muted/40'}"
					>
						<div class="flex items-start justify-between gap-1.5">
							<span class="line-clamp-1 text-sm font-medium text-foreground">
								{note.title || 'Untitled Note'}
							</span>
							<div class="flex shrink-0 items-center gap-1 text-muted-foreground">
								{#if note.isDaily}
									<CalendarDays class="size-3 text-sky-500" />
								{/if}
								{#if note.isPinned}
									<Pin class="size-3 text-amber-500" />
								{/if}
								{#if note.isArchived}
									<Archive class="size-3" />
								{/if}
							</div>
						</div>

						{#if note.excerpt}
							<p class="mt-1 line-clamp-2 text-xs text-muted-foreground">
								{note.excerpt}
							</p>
						{/if}

						<div class="mt-2 flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-muted-foreground">
							<div class="flex items-center gap-1.5">
								{#if note.checklistTotal > 0}
									<span class="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-medium">
										<CheckSquare class="size-3" />
										{note.checklistCompleted}/{note.checklistTotal}
									</span>
								{/if}
								{#each note.tags.slice(0, 2) as tag (tag)}
									<span class="text-[10px]">#{tag}</span>
								{/each}
							</div>
							<span>{formatRelativeDate(note.updatedAt)}</span>
						</div>
					</button>
				{/each}
			</div>
		{/if}
	</ScrollArea>
</div>
