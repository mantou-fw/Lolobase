<script lang="ts">
	import { goto } from '$app/navigation';
	import { ArrowUpRight } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import type { NoteDetail } from '#lib/domain/note/note.types.js';
	import { slugifyTitle } from '#lib/domain/page/page-path.js';
	import type { PublishState } from '#lib/domain/page/page.types.js';
	import { promoteNoteToPageCommand } from '#lib/remote/notes.remote.js';

	interface Props {
		open: boolean;
		note: NoteDetail;
		onPromoted?: (pagePath: string) => void;
	}

	let { open = $bindable(false), note, onPromoted }: Props = $props();

	let pageTitle = $state('');
	let pagePath = $state('');
	let description = $state('');
	let publishState = $state<PublishState>('published');
	let isSubmitting = $state(false);

	function initializeFields() {
		pageTitle = note.title || 'Untitled Page';
		const slug = slugifyTitle(pageTitle) || 'promoted-note';
		pagePath = note.isDaily ? `notes/daily-${note.dailyDate}` : `notes/${slug}`;
		description = note.excerpt.slice(0, 200);
		publishState = 'published';
	}

	async function handleSubmit(event: SubmitEvent) {
		event.preventDefault();
		if (!pagePath.trim() || !pageTitle.trim()) return;
		isSubmitting = true;
		try {
			const result = await promoteNoteToPageCommand({
				noteId: note.id,
				path: pagePath.trim(),
				title: pageTitle.trim(),
				description: description.trim(),
				publishState
			});
			open = false;
			toast.success(`Promoted note to /${result.page.path}`);
			onPromoted?.(result.page.path);
			await goto(`/${result.page.path}`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to promote note to wiki page');
		} finally {
			isSubmitting = false;
		}
	}
</script>

<Dialog.Root
	bind:open
	onOpenChange={(isOpen) => {
		if (isOpen) initializeFields();
	}}
>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title class="flex items-center gap-2">
				<ArrowUpRight class="size-4 text-primary" />
				<span>Promote Note to Wiki Page</span>
			</Dialog.Title>
			<Dialog.Description>
				Creates a versioned Wiki Page from this note's content and tags, and links this note to the new page.
			</Dialog.Description>
		</Dialog.Header>

		<form onsubmit={handleSubmit} class="space-y-4">
			<div class="space-y-1.5">
				<Label for="promote-title">Wiki Page Title</Label>
				<Input id="promote-title" bind:value={pageTitle} required />
			</div>

			<div class="space-y-1.5">
				<Label for="promote-path">Target Path</Label>
				<Input
					id="promote-path"
					bind:value={pagePath}
					placeholder="guides/my-topic"
					class="font-mono text-xs"
					required
				/>
			</div>

			<div class="space-y-1.5">
				<Label for="promote-desc">Description (optional)</Label>
				<Input id="promote-desc" bind:value={description} placeholder="Short summary for search" />
			</div>

			<div class="space-y-1.5">
				<Label for="promote-state">Publish State</Label>
				<select
					id="promote-state"
					bind:value={publishState}
					class="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
				>
					<option value="published">Published</option>
					<option value="draft">Draft</option>
				</select>
			</div>

			<Dialog.Footer>
				<Button type="button" variant="outline" onclick={() => (open = false)}>Cancel</Button>
				<Button type="submit" disabled={isSubmitting}>
					{isSubmitting ? 'Creating Page...' : 'Create Wiki Page'}
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
