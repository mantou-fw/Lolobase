<script lang="ts">
	import PublicDocsShell from '#lib/components/docs/PublicDocsShell.svelte';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();
</script>

{#if data.docsShell}
	<PublicDocsShell
		shell={data.docsShell}
		workspaceSlug={data.docsShell.workspaceSlug}
		isAuthenticated={data.isAuthenticated}
	>
		{@render children()}
	</PublicDocsShell>
{:else}
	<div class="min-h-screen bg-background text-foreground">
		{@render children()}
	</div>
{/if}
