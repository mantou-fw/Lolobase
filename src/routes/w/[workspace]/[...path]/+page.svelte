<script lang="ts">
	import PublicDocsPage from '#lib/components/docs/PublicDocsPage.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<PublicDocsPage pageData={data.pageData} />
