<script lang="ts">
	import type { PageDetail } from '#lib/domain/page/page.types.js';
	import MarkdownContent from './MarkdownContent.svelte';
	import PageBacklinks from './PageBacklinks.svelte';
	import PageBreadcrumb from './PageBreadcrumb.svelte';
	import PageCommentsSection from './PageCommentsSection.svelte';
	import PageHeader from './PageHeader.svelte';
	import PageToc from './PageToc.svelte';

	interface Props {
		page: PageDetail;
	}

	let { page }: Props = $props();
	let pendingAnnotationQuote = $state('');

	function handleAnnotateSelection(quoteText: string) {
		pendingAnnotationQuote = quoteText;
		document.getElementById('comments-section')?.scrollIntoView({ behavior: 'smooth' });
	}
</script>

<svelte:head>
	<title>{page.title} · Lolobase</title>
</svelte:head>

<div class="flex gap-8">
	<article class="min-w-0 flex-1">
		<PageBreadcrumb path={page.path} />
		<PageHeader {page} />

		<div class="mt-6">
			<MarkdownContent
				html={page.renderedHtml}
				enableAnnotations={true}
				onAnnotateSelection={handleAnnotateSelection}
			/>
		</div>

		<PageBacklinks backlinks={page.backlinks} outboundLinks={page.outboundLinks} />

		<PageCommentsSection
			pagePath={page.path}
			pendingQuote={pendingAnnotationQuote}
			onClearQuote={() => (pendingAnnotationQuote = '')}
		/>
	</article>

	<PageToc items={page.toc} />
</div>
