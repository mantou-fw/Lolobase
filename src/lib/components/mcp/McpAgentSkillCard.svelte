<script lang="ts">
	import { page } from '$app/state';
	import { BookOpenCheck, Check, Copy, Download } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { buildLolobaseSkillMarkdown, MCP_PROMPTS } from '#lib/domain/mcp/mcp-guide.js';

	let copied = $state(false);
	let expanded = $state(false);

	let endpointUrl = $derived(`${page.url.origin}/_mcp`);
	let skillMarkdown = $derived(buildLolobaseSkillMarkdown(endpointUrl));

	async function copySkill() {
		try {
			await navigator.clipboard.writeText(skillMarkdown);
			copied = true;
			toast.success('Copied SKILL.md to clipboard');
			setTimeout(() => {
				copied = false;
			}, 1800);
		} catch {
			toast.error('Unable to copy SKILL.md');
		}
	}

	function downloadSkill() {
		const blob = new Blob([skillMarkdown], { type: 'text/markdown;charset=utf-8' });
		const url = URL.createObjectURL(blob);
		const anchor = document.createElement('a');
		anchor.href = url;
		anchor.download = 'SKILL.md';
		anchor.click();
		URL.revokeObjectURL(url);
		toast.success('Downloaded SKILL.md');
	}
</script>

<Card.Root>
	<Card.Header>
		<div class="flex flex-wrap items-start justify-between gap-3">
			<div class="space-y-1">
				<Card.Title class="flex items-center gap-2 text-base">
					<BookOpenCheck class="size-4 text-muted-foreground" />
					<span>Agent Skill &amp; Built-In MCP Instructions</span>
				</Card.Title>
				<Card.Description>
					Connected MCP clients automatically receive server <code class="font-mono text-xs">instructions</code>,
					<code class="font-mono text-xs">prompts/list</code> workflows, and the
					<code class="font-mono text-xs">get_agent_guide</code> tool. You can also save this
					<code class="font-mono text-xs">SKILL.md</code> into your agent's skills folder
					(e.g. <code class="font-mono text-xs">.agents/skills/lolobase/SKILL.md</code>).
				</Card.Description>
			</div>

			<div class="flex shrink-0 items-center gap-1.5">
				<Button type="button" variant="outline" size="sm" class="h-8 gap-1.5 text-xs" onclick={copySkill}>
					{#if copied}
						<Check class="size-3.5 text-emerald-600" />
						<span>Copied</span>
					{:else}
						<Copy class="size-3.5" />
						<span>Copy SKILL.md</span>
					{/if}
				</Button>
				<Button type="button" variant="secondary" size="sm" class="h-8 gap-1.5 text-xs" onclick={downloadSkill}>
					<Download class="size-3.5" />
					<span>Download</span>
				</Button>
			</div>
		</div>
	</Card.Header>

	<Card.Content class="space-y-3">
		<div class="flex flex-wrap items-center gap-1.5">
			<span class="text-xs text-muted-foreground">Built-in MCP Prompts:</span>
			{#each MCP_PROMPTS as prompt (prompt.name)}
				<Badge variant="outline" class="font-mono text-[11px]" title={prompt.description}>
					{prompt.name}
				</Badge>
			{/each}
		</div>

		<div class="space-y-2">
			<pre
				class="overflow-x-auto rounded-lg border border-border bg-muted/50 p-3 font-mono text-xs leading-relaxed text-foreground {expanded
					? 'max-h-[34rem]'
					: 'max-h-44'}"
			><code>{skillMarkdown}</code></pre>
			<Button
				type="button"
				variant="ghost"
				size="sm"
				class="h-7 px-2 text-xs text-muted-foreground"
				onclick={() => (expanded = !expanded)}
			>
				{expanded ? 'Collapse SKILL.md preview' : 'Expand full SKILL.md preview'}
			</Button>
		</div>
	</Card.Content>
</Card.Root>
