<script lang="ts">
	import { page } from '$app/state';
	import { Check, Copy, Terminal } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import {
		MCP_CLIENT_SNIPPETS,
		MCP_TOKEN_PLACEHOLDER
	} from '#lib/domain/mcp/mcp-clients.js';

	interface Props {
		token?: string;
		compact?: boolean;
	}

	let { token = MCP_TOKEN_PLACEHOLDER, compact = false }: Props = $props();

	let activeKey = $state(MCP_CLIENT_SNIPPETS[0].key);
	let copied = $state(false);

	let endpointUrl = $derived(`${page.url.origin}/_mcp`);
	let activeSnippet = $derived(
		MCP_CLIENT_SNIPPETS.find((item) => item.key === activeKey) ?? MCP_CLIENT_SNIPPETS[0]
	);
	let renderedCode = $derived(activeSnippet.buildSnippet(endpointUrl, token));

	async function copySnippet() {
		try {
			await navigator.clipboard.writeText(renderedCode);
			copied = true;
			toast.success(`Copied ${activeSnippet.label} snippet`);
			setTimeout(() => {
				copied = false;
			}, 1800);
		} catch {
			toast.error('Unable to copy to clipboard');
		}
	}
</script>

<div class="space-y-2.5">
	<div class="flex flex-wrap items-center justify-between gap-2">
		<div class="inline-flex flex-wrap rounded-md border border-border bg-muted/40 p-0.5">
			{#each MCP_CLIENT_SNIPPETS as item (item.key)}
				<Button
					type="button"
					variant={activeKey === item.key ? 'secondary' : 'ghost'}
					size="sm"
					class="h-7 px-2.5 text-xs"
					onclick={() => (activeKey = item.key)}
				>
					{item.label}
				</Button>
			{/each}
		</div>

		<Button type="button" variant="outline" size="sm" class="h-7 gap-1.5 text-xs" onclick={copySnippet}>
			{#if copied}
				<Check class="size-3.5 text-emerald-600" />
				<span>Copied</span>
			{:else}
				<Copy class="size-3.5" />
				<span>Copy</span>
			{/if}
		</Button>
	</div>

	<p class="flex items-center gap-1.5 text-xs text-muted-foreground">
		<Terminal class="size-3.5 shrink-0" />
		<span>{activeSnippet.hint}</span>
	</p>

	<pre
		class="overflow-x-auto rounded-lg border border-border bg-muted/50 p-3 font-mono text-xs leading-relaxed text-foreground {compact
			? 'max-h-44'
			: 'max-h-72'}"
	><code>{renderedCode}</code></pre>
</div>
