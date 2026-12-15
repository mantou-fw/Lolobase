<script lang="ts">
	import { FilePlus2, FileQuestion, Home } from '@lucide/svelte';
	import EmptyState from '#lib/components/shared/EmptyState.svelte';
	import { Button } from '#lib/components/ui/button/index.js';

	interface Props {
		path: string;
	}

	let { path }: Props = $props();
</script>

<div class="py-10">
	{#if !path}
		<EmptyState icon={FileQuestion} title="Home page unavailable"
			description="Your role does not have access to this workspace’s home page.">
			{#snippet action()}
				<Button href="/_work">Open daily brief</Button>
			{/snippet}
		</EmptyState>
	{:else}
	<EmptyState
		icon={FileQuestion}
		title={`Page "/${path}" does not exist yet`}
		description="You can create this page right now at this exact path, or head back to the home page."
	>
		{#snippet action()}
			<div class="flex flex-wrap items-center justify-center gap-2">
				<Button href={`/_new?path=${encodeURIComponent(path)}`} class="gap-1.5">
					<FilePlus2 class="size-4" />
					Create /{path}
				</Button>
				<Button href="/" variant="outline" class="gap-1.5">
					<Home class="size-4" />
					Back to Home
				</Button>
			</div>
		{/snippet}
	</EmptyState>
	{/if}
</div>
