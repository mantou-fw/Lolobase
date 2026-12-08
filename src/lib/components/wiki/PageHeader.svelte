<script lang="ts">
	import { Clock, Lock, Pin, Tag } from '@lucide/svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { formatRelativeDate } from '#lib/domain/format.js';
	import type { PageDetail } from '#lib/domain/page/page.types.js';
	import PageActions from './PageActions.svelte';

	interface Props {
		page: PageDetail;
	}

	let { page }: Props = $props();
</script>

<div class="border-b border-border pb-5">
	<div class="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
		<div class="min-w-0 space-y-2">
			<div class="flex flex-wrap items-center gap-2.5">
				{#if page.icon}
					<span class="flex size-8 shrink-0 items-center justify-center text-2xl leading-none">
						{page.icon}
					</span>
				{/if}
				<h1 class="text-2xl font-bold leading-tight tracking-tight text-foreground sm:text-3xl">
					{page.title}
				</h1>
				{#if page.publishState === 'draft'}
					<Badge variant="secondary">Draft</Badge>
				{/if}
				{#if page.isPinned}
					<Badge variant="outline" class="inline-flex items-center gap-1">
						<Pin class="size-3 shrink-0" />
						<span>Pinned</span>
					</Badge>
				{/if}
				{#if page.isLocked}
					<Badge variant="outline" class="inline-flex items-center gap-1">
						<Lock class="size-3 shrink-0" />
						<span>Locked</span>
					</Badge>
				{/if}
			</div>

			{#if page.description}
				<p class="text-sm text-muted-foreground sm:text-base">{page.description}</p>
			{/if}
		</div>

		<PageActions {page} />
	</div>

	<div class="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
		<span class="inline-flex items-center gap-1.5">
			<Clock class="size-3.5 shrink-0" />
			<span>Updated {formatRelativeDate(page.updatedAt)}</span>
		</span>
		<span>{page.wordCount} words · {page.readingTimeMinutes} min read</span>
		<span class="font-mono">/{page.path}</span>

		{#if page.tags.length > 0}
			<div class="flex flex-wrap items-center gap-1.5">
				<Tag class="size-3.5 shrink-0" />
				{#each page.tags as tag (tag)}
					<a href={`/_tags?t=${encodeURIComponent(tag)}`} class="inline-flex">
						<Badge variant="secondary" class="cursor-pointer hover:bg-accent">#{tag}</Badge>
					</a>
				{/each}
			</div>
		{/if}
	</div>
</div>
