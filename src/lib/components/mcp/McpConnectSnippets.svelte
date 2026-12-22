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
	let copiedKey = $state<string | null>(null);

	let endpointUrl = $derived(`${page.url.origin}/_mcp`);
	let activeSnippet = $derived(
		MCP_CLIENT_SNIPPETS.find((item) => item.key === activeKey) ?? MCP_CLIENT_SNIPPETS[0]
	);
	let renderedCode = $derived(activeSnippet.buildSnippet(endpointUrl, token));

	async function copySnippet(key = activeKey) {
		const snippet =
			MCP_CLIENT_SNIPPETS.find((item) => item.key === key) ?? MCP_CLIENT_SNIPPETS[0];
		try {
			if (!navigator.clipboard?.writeText) {
				throw new Error('Clipboard is not available in this browser');
			}
			await navigator.clipboard.writeText(snippet.buildSnippet(endpointUrl, token));
			copiedKey = key;
			toast.success(`Copied ${snippet.label} snippet`);
			setTimeout(() => {
				if (copiedKey === key) copiedKey = null;
			}, 1800);
		} catch {
			toast.error('Unable to copy to clipboard');
		}
	}
</script>

<div class="space-y-2.5">
	<div class="flex flex-wrap items-center justify-between gap-2">
		<div class="inline-flex flex-wrap rounded-md border border-border bg-muted/40 p-0.5" role="tablist" aria-label="MCP client configuration">
			{#each MCP_CLIENT_SNIPPETS as item (item.key)}
				<Button
					type="button"
					variant={activeKey === item.key ? 'secondary' : 'ghost'}
					size="sm"
					class="h-7 px-2.5 text-xs"
					role="tab"
					aria-selected={activeKey === item.key}
					onclick={() => (activeKey = item.key)}
				>
					{item.label}
				</Button>
			{/each}
		</div>

		<Button
			type="button"
			variant="outline"
			size="sm"
			class="h-7 gap-1.5 text-xs"
			onclick={() => copySnippet(activeKey)}
			aria-label={`Copy ${activeSnippet.label} MCP configuration`}
		>
			{#if copiedKey === activeKey}
				<Check class="size-3.5 text-emerald-600" />
				<span>Copied</span>
			{:else}
				<Copy class="size-3.5" />
				<span>Copy</span>
			{/if}
		</Button>
	</div>

	<div class="flex flex-wrap items-center gap-1.5" aria-label="One-click copy MCP client configurations">
		<span class="text-xs text-muted-foreground">One-click copy:</span>
		{#each MCP_CLIENT_SNIPPETS as item (item.key)}
			<Button
				type="button"
				variant={copiedKey === item.key ? 'secondary' : 'outline'}
				size="sm"
				class="h-7 gap-1.5 px-2 text-xs"
				onclick={() => copySnippet(item.key)}
				aria-label={`Copy ${item.label} connection snippet`}
			>
				{#if copiedKey === item.key}
					<Check class="size-3.5 text-emerald-600" />
				{:else}
					<Copy class="size-3.5" />
				{/if}
				<span>{item.label}</span>
			</Button>
		{/each}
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
