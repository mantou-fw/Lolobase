<script lang="ts">
	import { page } from '$app/state';
	import MarkdownEditor from '#lib/components/editor/MarkdownEditor.svelte';
	import { normalizePagePath } from '#lib/domain/page/page-path.js';

	let initialPath = $derived(normalizePagePath(page.url.searchParams.get('path') ?? ''));
	let folderPrefix = $derived(normalizePagePath(page.url.searchParams.get('folder') ?? ''));
</script>

<svelte:head>
	<title>New Page · Lolobase</title>
</svelte:head>

<MarkdownEditor mode="create" {initialPath} {folderPrefix} />
