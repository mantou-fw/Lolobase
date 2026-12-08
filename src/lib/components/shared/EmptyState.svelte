<script lang="ts">
	import type { Component, Snippet } from 'svelte';

	interface Props {
		icon?: Component<{ class?: string }>;
		title: string;
		description: string;
		action?: Snippet;
	}

	let { icon: Icon, title, description, action }: Props = $props();
</script>

<div
	class="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-muted/20 px-6 py-12 text-center"
>
	{#if Icon}
		<div class="mb-3 flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground">
			<Icon class="size-5" />
		</div>
	{/if}
	<h3 class="text-base font-semibold text-foreground">{title}</h3>
	<p class="mt-1 max-w-md text-sm text-muted-foreground">{description}</p>
	{#if action}
		<div class="mt-5">
			{@render action()}
		</div>
	{/if}
</div>
