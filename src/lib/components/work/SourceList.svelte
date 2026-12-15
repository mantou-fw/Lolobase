<script lang="ts">
	import { FileText, StickyNote, MessageCircle, GitPullRequest, SquareCheck } from '@lucide/svelte';
	import { formatRelativeDate } from '#lib/domain/format.js';
	import type { WorkSource } from '#lib/domain/work/work.js';

	const icons = { page: FileText, note: StickyNote, task: SquareCheck, comment: MessageCircle, review: GitPullRequest };
	let { sources, timestamps = false }: { sources: WorkSource[]; timestamps?: boolean } = $props();
</script>

<ul>
	{#each sources as source (source.id)}
		{@const Icon = icons[source.kind]}
		<li>
			<a class="-mx-2 flex items-start gap-3 rounded-md px-2 py-2.5 hover:bg-muted focus-visible:bg-muted" href={source.href}>
				<Icon class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
				<span class="min-w-0 flex-1">
					<span class="line-clamp-2 text-sm font-medium wrap-anywhere">{source.title}</span>
					<span class="mt-0.5 block truncate text-xs text-muted-foreground">{source.detail}</span>
				</span>
				{#if timestamps}
					<time datetime={source.updatedAt} class="shrink-0 pt-0.5 text-xs text-muted-foreground">{formatRelativeDate(source.updatedAt)}</time>
				{/if}
			</a>
		</li>
	{/each}
</ul>
