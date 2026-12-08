<script lang="ts">
	import { Clock, RotateCcw } from '@lucide/svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { formatRelativeDate } from '#lib/domain/format.js';
	import type { PageVersion } from '#lib/domain/page/page.types.js';

	interface Props {
		versions: PageVersion[];
		selectedVersionId: string;
		compareVersionId: string;
		isLocked: boolean;
		isRestoring: boolean;
		onSelectVersion: (id: string) => void;
		onSelectCompare: (id: string) => void;
		onRestore: (version: PageVersion) => void;
	}

	let {
		versions,
		selectedVersionId,
		compareVersionId,
		isLocked,
		isRestoring,
		onSelectVersion,
		onSelectCompare,
		onRestore
	}: Props = $props();
</script>

<div class="space-y-2">
	{#each versions as version, index (version.id)}
		{@const isSelected = version.id === selectedVersionId}
		{@const isCompare = version.id === compareVersionId}
		<div
			class="rounded-lg border p-3 transition-colors {isSelected
				? 'border-primary bg-accent/40'
				: 'border-border bg-card hover:bg-muted/30'}"
		>
			<div class="flex items-start justify-between gap-2">
				<button
					type="button"
					onclick={() => onSelectVersion(version.id)}
					class="min-w-0 flex-1 text-left"
				>
					<div class="flex flex-wrap items-center gap-1.5">
						<span class="font-mono text-xs font-semibold">v{version.versionNumber}</span>
						<Badge variant="secondary" class="text-[10px] capitalize">{version.action}</Badge>
						{#if index === 0}
							<Badge variant="outline" class="text-[10px]">Current</Badge>
						{/if}
					</div>
					<p class="mt-1 truncate text-sm font-medium">{version.title}</p>
					{#if version.reason}
						<p class="mt-0.5 text-xs text-muted-foreground">{version.reason}</p>
					{/if}
					<p class="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground">
						<Clock class="size-3" />
						{formatRelativeDate(version.createdAt)}
					</p>
				</button>

				<div class="flex shrink-0 flex-col items-end gap-1">
					<Button
						type="button"
						variant={isCompare ? 'secondary' : 'ghost'}
						size="sm"
						class="h-6 px-2 text-[11px]"
						onclick={() => onSelectCompare(version.id)}
					>
						{isCompare ? 'Base' : 'Diff Base'}
					</Button>

					{#if index > 0 && !isLocked}
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={isRestoring}
							class="h-6 gap-1 px-2 text-[11px]"
							onclick={() => onRestore(version)}
						>
							<RotateCcw class="size-3" />
							Restore
						</Button>
					{/if}
				</div>
			</div>
		</div>
	{/each}
</div>
