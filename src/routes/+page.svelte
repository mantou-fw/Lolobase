<script lang="ts">
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import PageNotFoundPrompt from '#lib/components/wiki/PageNotFoundPrompt.svelte';
	import PageViewer from '#lib/components/wiki/PageViewer.svelte';
	import { fetchHomePage } from '#lib/remote/pages.remote.js';
</script>

<AsyncBoundary>
	{@const home = await fetchHomePage()}
	{#if home.page}
		<PageViewer page={home.page} />
	{:else}
		<PageNotFoundPrompt path={home.homePath} />
	{/if}
</AsyncBoundary>
