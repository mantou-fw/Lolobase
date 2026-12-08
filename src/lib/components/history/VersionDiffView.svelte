<script lang="ts">
	import { Badge } from '#lib/components/ui/badge/index.js';
	import type { PageDiffLine, PageDiffSummary } from '#lib/domain/page/page.types.js';

	interface Props {
		lines: PageDiffLine[];
		summary: PageDiffSummary;
		fromLabel: string;
		toLabel: string;
	}

	let { lines, summary, fromLabel, toLabel }: Props = $props();
</script>

<div class="overflow-hidden rounded-lg border border-border">
	<div class="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2.5 text-xs">
		<span class="font-medium text-foreground">
			Comparing <span class="font-mono">{fromLabel}</span> → <span class="font-mono">{toLabel}</span>
		</span>
		<div class="flex items-center gap-2">
			<Badge variant="outline" class="border-emerald-500/40 text-emerald-600 dark:text-emerald-400">
				+{summary.added} added
			</Badge>
			<Badge variant="outline" class="border-rose-500/40 text-rose-600 dark:text-rose-400">
				-{summary.removed} removed
			</Badge>
		</div>
	</div>

	<div class="max-h-[540px] overflow-auto bg-card font-mono text-xs">
		{#each lines as line, idx (idx)}
			<div
				class="flex border-b border-border/30 last:border-b-0 {line.type === 'added'
					? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
					: line.type === 'removed'
						? 'bg-rose-500/10 text-rose-800 dark:text-rose-300'
						: 'text-muted-foreground'}"
			>
				<span class="w-10 shrink-0 select-none border-r border-border/40 px-2 py-0.5 text-right opacity-60">
					{line.leftLine ?? ''}
				</span>
				<span class="w-10 shrink-0 select-none border-r border-border/40 px-2 py-0.5 text-right opacity-60">
					{line.rightLine ?? ''}
				</span>
				<span class="w-5 shrink-0 select-none px-1 py-0.5 text-center font-bold">
					{line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' '}
				</span>
				<pre class="flex-1 whitespace-pre-wrap break-all px-2 py-0.5">{line.content || ' '}</pre>
			</div>
		{/each}
	</div>
</div>
