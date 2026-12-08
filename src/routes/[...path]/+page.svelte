<script lang="ts">
	import { page } from '$app/state';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import PageNotFoundPrompt from '#lib/components/wiki/PageNotFoundPrompt.svelte';
	import PageViewer from '#lib/components/wiki/PageViewer.svelte';
	import { isReservedPath, normalizePagePath } from '#lib/domain/page/page-path.js';
	import { fetchPageByPath } from '#lib/remote/pages.remote.js';

	let normalizedPath = $derived(normalizePagePath(page.params.path ?? ''));
	let validWikiPath = $derived(Boolean(normalizedPath) && !isReservedPath(normalizedPath));
</script>

{#if !validWikiPath}
	<PageNotFoundPrompt path={normalizedPath || 'home'} />
{:else}
	<AsyncBoundary>
		{@const wikiPage = await fetchPageByPath(normalizedPath)}
		{#if wikiPage}
			<PageViewer page={wikiPage} />
		{:else}
			<PageNotFoundPrompt path={normalizedPath} />
		{/if}
	</AsyncBoundary>
{/if}
