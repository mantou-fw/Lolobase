<script lang="ts">
	import type { Snippet } from 'svelte';
	import { AlertTriangle, RefreshCw } from '@lucide/svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';

	interface Props {
		children: Snippet;
		pending?: Snippet;
		compact?: boolean;
	}

	let { children, pending, compact = false }: Props = $props();

	function extractErrorMessage(err: unknown): string {
		if (err instanceof Error) return err.message;
		if (typeof err === 'object' && err && 'body' in err) {
			const body = (err as { body?: { message?: string } }).body;
			if (body?.message) return body.message;
		}
		return 'Something went wrong while loading data.';
	}
</script>

<svelte:boundary>
	{@render children()}

	{#snippet pending()}
		{#if pending}
			{@render pending()}
		{:else if compact}
			<div class="space-y-2 py-2">
				<Skeleton class="h-4 w-3/4" />
				<Skeleton class="h-4 w-1/2" />
				<Skeleton class="h-4 w-2/3" />
			</div>
		{:else}
			<div class="space-y-4 py-6">
				<Skeleton class="h-8 w-2/5" />
				<Skeleton class="h-4 w-3/5" />
				<div class="space-y-2 pt-4">
					<Skeleton class="h-4 w-full" />
					<Skeleton class="h-4 w-11/12" />
					<Skeleton class="h-4 w-4/5" />
				</div>
			</div>
		{/if}
	{/snippet}

	{#snippet failed(error, reset)}
		<div
			class="flex flex-col items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm"
		>
			<div class="flex items-center gap-2 font-medium text-destructive">
				<AlertTriangle class="size-4 shrink-0" />
				<span>Unable to load section</span>
			</div>
			<p class="text-muted-foreground">{extractErrorMessage(error)}</p>
			<Button variant="outline" size="sm" onclick={reset}>
				<RefreshCw class="mr-1.5 size-3.5" />
				Retry
			</Button>
		</div>
	{/snippet}
</svelte:boundary>
