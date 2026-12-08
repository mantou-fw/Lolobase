<script lang="ts">
	import { Plus, X } from '@lucide/svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { normalizeSegment } from '#lib/domain/page/page-path.js';

	interface Props {
		tags: string[];
	}

	let { tags = $bindable([]) }: Props = $props();
	let draftTag = $state('');

	function addCurrentTag() {
		const normalized = normalizeSegment(draftTag);
		if (!normalized) {
			draftTag = '';
			return;
		}
		if (!tags.includes(normalized)) {
			tags = [...tags, normalized];
		}
		draftTag = '';
	}

	function removeTag(target: string) {
		tags = tags.filter((item) => item !== target);
	}

	function handleKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter' || event.key === ',') {
			event.preventDefault();
			addCurrentTag();
		}
	}
</script>

<div class="space-y-2">
	<div class="flex gap-2">
		<Input
			bind:value={draftTag}
			onkeydown={handleKeydown}
			placeholder="Add tag (press Enter)"
			class="h-8 text-xs"
		/>
		<Button type="button" variant="outline" size="sm" class="h-8 px-2.5" onclick={addCurrentTag}>
			<Plus class="size-3.5" />
		</Button>
	</div>

	{#if tags.length > 0}
		<div class="flex flex-wrap gap-1.5">
			{#each tags as tag (tag)}
				<Badge variant="secondary" class="gap-1 pr-1">
					#{tag}
					<button
						type="button"
						onclick={() => removeTag(tag)}
						class="rounded-full p-0.5 hover:bg-muted-foreground/20"
						aria-label={`Remove tag ${tag}`}
					>
						<X class="size-3" />
					</button>
				</Badge>
			{/each}
		</div>
	{/if}
</div>
