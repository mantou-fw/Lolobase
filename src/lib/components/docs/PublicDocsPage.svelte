<script lang="ts">
	import { Clock } from '@lucide/svelte';
	import PageToc from '#lib/components/wiki/PageToc.svelte';
	import PublicPageActions from '#lib/components/docs/PublicPageActions.svelte';
	import { formatRelativeDate } from '#lib/domain/format.js';
	import { buildBreadcrumbs } from '#lib/domain/page/page-path.js';
	import type { PublicDocsPageData } from '#lib/domain/docs/public-docs.types.js';

	interface Props {
		pageData: PublicDocsPageData;
	}

	let { pageData }: Props = $props();

	let breadcrumbs = $derived(buildBreadcrumbs(pageData.path));
	let workspaceBase = $derived(`/w/${encodeURIComponent(pageData.workspaceSlug)}`);
	let versionQuery = $derived(pageData.currentVersionId ? `?version=${encodeURIComponent(pageData.currentVersionId)}` : '');

	function breadcrumbHref(targetPath: string): string {
		const encoded = targetPath
			.split('/')
			.filter(Boolean)
			.map((segment) => encodeURIComponent(segment))
			.join('/');
		return `${workspaceBase}/${encoded}${versionQuery}`;
	}
</script>

<svelte:head>
	<title>{pageData.meta.title}</title>
	<meta name="description" content={pageData.meta.description} />
	<link rel="canonical" href={pageData.meta.canonicalUrl} />
	<meta property="og:type" content={pageData.meta.ogType} />
	<meta property="og:title" content={pageData.meta.title} />
	<meta property="og:description" content={pageData.meta.description} />
	<meta property="og:url" content={pageData.meta.ogUrl} />
	<meta property="og:site_name" content={pageData.meta.ogSiteName} />
	<meta name="twitter:card" content={pageData.meta.twitterCard} />
	<meta name="twitter:title" content={pageData.meta.twitterTitle} />
	<meta name="twitter:description" content={pageData.meta.twitterDescription} />
	{#if pageData.shell.branding.favicon}
		<link rel="icon" href={pageData.shell.branding.favicon} />
	{/if}
</svelte:head>

<div class="flex gap-8">
	<article class="min-w-0 flex-1">
		<nav aria-label="Breadcrumb" class="mb-4 text-xs text-muted-foreground">
			<ol class="flex flex-wrap items-center gap-1.5">
				<li>
					<a href={`${workspaceBase}${versionQuery}`} class="hover:text-foreground">Docs</a>
				</li>
				{#each breadcrumbs as item (item.path)}
					<li aria-hidden="true">/</li>
					<li>
						{#if item.isLast}
							<span class="text-foreground">{item.label}</span>
						{:else}
							<a href={breadcrumbHref(item.path)} class="hover:text-foreground">{item.label}</a>
						{/if}
					</li>
				{/each}
			</ol>
		</nav>

		<header class="border-b border-border pb-5">
			<div class="flex flex-wrap items-center gap-2.5">
				{#if pageData.icon}
					<span class="text-2xl leading-none" aria-hidden="true">{pageData.icon}</span>
				{/if}
				<h1 class="text-2xl font-bold leading-tight tracking-tight text-foreground sm:text-3xl">
					{pageData.title}
				</h1>
				<div class="ml-auto">
					<PublicPageActions {pageData} />
				</div>
			</div>
			{#if pageData.description}
				<p class="mt-2 text-sm text-muted-foreground sm:text-base">{pageData.description}</p>
			{/if}
			<div class="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
				<span class="inline-flex items-center gap-1.5">
					<Clock class="size-3.5" />
					<span>Updated {formatRelativeDate(pageData.updatedAt)}</span>
				</span>
				<span class="font-mono">/{pageData.path}</span>
			</div>
		</header>

		<div class="wiki-prose mt-6">
			<!-- Sanitized server-side by markdown.service.ts (MDX component whitelist + snippets). -->
			{@html pageData.html}
		</div>

		{#if pageData.openapi}
			<section class="mt-10 border-t border-border pt-6" aria-label="OpenAPI reference">
				<div class="wiki-prose openapi-prose">
					{@html pageData.openapi.html}
				</div>
			</section>
		{/if}
	</article>

	<PageToc items={pageData.toc} />
</div>
