<script lang="ts">
	import * as Card from '#lib/components/ui/card/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import type { PublishState } from '#lib/domain/page/page.types.js';
	import TagInput from './TagInput.svelte';

	interface Props {
		path: string;
		description: string;
		icon: string;
		tags: string[];
		publishState: PublishState;
		reason: string;
		isNew: boolean;
		onPathManualEdit?: () => void;
	}

	let {
		path = $bindable(''),
		description = $bindable(''),
		icon = $bindable(''),
		tags = $bindable([]),
		publishState = $bindable<PublishState>('published'),
		reason = $bindable(''),
		isNew,
		onPathManualEdit
	}: Props = $props();

	const quickIcons = ['📄', '📚', '🚀', '🏛️', '🗄️', '⚙️', '💡', '🔧', '📌', '🧪'];

	let isPublished = $derived(publishState === 'published');

	function handlePublishToggle(checked: boolean) {
		publishState = checked ? 'published' : 'draft';
	}
</script>

<Card.Root>
	<Card.Header class="pb-3">
		<Card.Title class="text-sm font-semibold">Page Metadata</Card.Title>
		<Card.Description class="text-xs">Path routing, tags, visibility, and revision note</Card.Description>
	</Card.Header>
	<Card.Content class="space-y-4">
		<div class="space-y-1.5">
			<Label for="editor-path" class="text-xs">Route Path</Label>
			<div class="flex items-center">
				<span
					class="flex h-8 items-center rounded-l-md border border-r-0 border-input bg-muted px-2 font-mono text-xs text-muted-foreground"
				>
					/
				</span>
				<Input
					id="editor-path"
					bind:value={path}
					oninput={() => onPathManualEdit?.()}
					placeholder="guides/my-note"
					class="h-8 rounded-l-none font-mono text-xs"
					required
				/>
			</div>
			<p class="text-[11px] text-muted-foreground">
				Use slashes for folders, e.g. <code class="font-mono">engineering/runbooks/deploy</code>
			</p>
		</div>

		<div class="space-y-1.5">
			<Label for="editor-desc" class="text-xs">Description</Label>
			<Input
				id="editor-desc"
				bind:value={description}
				placeholder="Short summary for search and page header"
				class="h-8 text-xs"
			/>
		</div>

		<div class="space-y-1.5">
			<Label for="editor-icon" class="text-xs">Icon (optional emoji)</Label>
			<div class="flex items-center gap-2">
				<Input id="editor-icon" bind:value={icon} placeholder="📄" class="h-8 w-16 text-center text-sm" />
				<div class="flex flex-wrap gap-1">
					{#each quickIcons as emoji (emoji)}
						<button
							type="button"
							onclick={() => (icon = emoji)}
							class="flex size-7 items-center justify-center rounded border border-border text-sm hover:bg-muted"
						>
							{emoji}
						</button>
					{/each}
				</div>
			</div>
		</div>

		<div class="space-y-1.5">
			<Label class="text-xs">Tags</Label>
			<TagInput bind:tags />
		</div>

		<div class="flex items-center justify-between rounded-md border border-border px-3 py-2">
			<div>
				<p class="text-xs font-medium">Published</p>
				<p class="text-[11px] text-muted-foreground">
					{isPublished ? 'Visible as published page' : 'Saved as draft'}
				</p>
			</div>
			<Switch checked={isPublished} onCheckedChange={handlePublishToggle} />
		</div>

		<div class="space-y-1.5">
			<Label for="editor-reason" class="text-xs">Change Summary</Label>
			<Input
				id="editor-reason"
				bind:value={reason}
				placeholder={isNew ? 'Initial version' : 'What changed in this revision?'}
				class="h-8 text-xs"
			/>
		</div>
	</Card.Content>
</Card.Root>
