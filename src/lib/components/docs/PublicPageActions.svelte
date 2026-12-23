<script lang="ts">
	import { Check, ChevronDown, Copy, ExternalLink, FileText, Terminal } from '@lucide/svelte';
	import { buildPublicPageActionLinks } from '#lib/domain/docs/public-page-actions.js';
	import type { PublicDocsPageData } from '#lib/domain/docs/public-docs.types.js';

	interface Props {
		pageData: PublicDocsPageData;
	}

	let { pageData }: Props = $props();

	let links = $derived(
		buildPublicPageActionLinks({
			workspaceSlug: pageData.workspaceSlug,
			pagePath: pageData.path,
			pageUrl: pageData.meta.canonicalUrl
		})
	);
	let contextual = $derived(
		pageData.contextual ?? {
			enabled: true,
			actions: {
				copyPage: true,
				viewMarkdown: true,
				openIn: true,
				copyMcpUrl: true,
				ide: true
			}
		}
	);
	let showMenu = $derived(
		contextual.enabled &&
			(contextual.actions.copyPage ||
				contextual.actions.viewMarkdown ||
				contextual.actions.openIn ||
				contextual.actions.copyMcpUrl ||
				contextual.actions.ide)
	);

	type CopyStatus = 'idle' | 'copying' | 'copied' | 'error';
	let pageCopyStatus = $state<CopyStatus>('idle');
	let mcpCopyStatus = $state<CopyStatus>('idle');

	async function writeClipboard(text: string): Promise<boolean> {
		try {
			if (navigator.clipboard?.writeText) {
				await navigator.clipboard.writeText(text);
				return true;
			}
		} catch {
			// Fall through to the legacy selection-based copy.
		}
		try {
			const area = document.createElement('textarea');
			area.value = text;
			area.setAttribute('readonly', '');
			area.style.position = 'fixed';
			area.style.opacity = '0';
			document.body.appendChild(area);
			area.select();
			const copied = document.execCommand('copy');
			area.remove();
			return copied;
		} catch {
			return false;
		}
	}

	async function copyPage(): Promise<void> {
		if (pageCopyStatus === 'copying') return;
		pageCopyStatus = 'copying';
		try {
			const response = await fetch(links.markdownUrl, { headers: { accept: 'text/markdown' } });
			if (!response.ok) throw new Error('markdown unavailable');
			const markdown = await response.text();
			pageCopyStatus = (await writeClipboard(markdown)) ? 'copied' : 'error';
			if (pageCopyStatus === 'copied') {
				void fetch(`/w/${encodeURIComponent(pageData.workspaceSlug)}/_api/copy-markdown`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ pagePath: pageData.path })
				}).catch(() => undefined);
			}
		} catch {
			pageCopyStatus = 'error';
		}
	}

	async function copyMcpUrl(): Promise<void> {
		mcpCopyStatus = (await writeClipboard(links.mcpUrl)) ? 'copied' : 'error';
	}

	const itemClass =
		'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60';
</script>

{#if showMenu}
	<details class="group relative">
		<summary
			class="inline-flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
			aria-label="Open page actions"
		>
			<Copy class="size-3.5" aria-hidden="true" />
			<span>Page actions</span>
			<ChevronDown class="size-3.5 transition-transform group-open:rotate-180" aria-hidden="true" />
		</summary>
		<div
			class="absolute right-0 z-40 mt-1 w-64 rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-lg"
			role="group"
			aria-label="Page actions"
		>
			{#if contextual.actions.copyPage}
				<button
					type="button"
					class={itemClass}
					onclick={copyPage}
					disabled={pageCopyStatus === 'copying'}
				>
					{#if pageCopyStatus === 'copied'}
						<Check class="size-3.5" aria-hidden="true" />
					{:else}
						<Copy class="size-3.5" aria-hidden="true" />
					{/if}
					<span>Copy page</span>
					<span class="ml-auto text-[11px] text-muted-foreground" aria-live="polite">
						{pageCopyStatus === 'copied'
							? 'Copied'
							: pageCopyStatus === 'error'
								? 'Copy failed'
								: pageCopyStatus === 'copying'
									? 'Copying…'
									: ''}
					</span>
				</button>
			{/if}
			{#if contextual.actions.viewMarkdown}
				<a class={itemClass} href={links.markdownUrl}>
					<FileText class="size-3.5" aria-hidden="true" />
					<span>View as Markdown</span>
					<ExternalLink class="ml-auto size-3.5" aria-hidden="true" />
				</a>
			{/if}
			{#if contextual.actions.openIn}
				<a
					class={itemClass}
					href={links.chatgptUrl}
					target="_blank"
					rel="noopener noreferrer"
				>
					<span>Open in ChatGPT</span>
					<ExternalLink class="ml-auto size-3.5" aria-hidden="true" />
				</a>
				<a class={itemClass} href={links.claudeUrl} target="_blank" rel="noopener noreferrer">
					<span>Open in Claude</span>
					<ExternalLink class="ml-auto size-3.5" aria-hidden="true" />
				</a>
				<a
					class={itemClass}
					href={links.perplexityUrl}
					target="_blank"
					rel="noopener noreferrer"
				>
					<span>Open in Perplexity</span>
					<ExternalLink class="ml-auto size-3.5" aria-hidden="true" />
				</a>
			{/if}
			{#if contextual.actions.copyMcpUrl}
				<button type="button" class={itemClass} onclick={copyMcpUrl}>
					{#if mcpCopyStatus === 'copied'}
						<Check class="size-3.5" aria-hidden="true" />
					{:else}
						<Terminal class="size-3.5" aria-hidden="true" />
					{/if}
					<span>Copy MCP URL</span>
					<span class="ml-auto text-[11px] text-muted-foreground" aria-live="polite">
						{mcpCopyStatus === 'copied' ? 'Copied' : mcpCopyStatus === 'error' ? 'Copy failed' : ''}
					</span>
				</button>
			{/if}
			{#if contextual.actions.ide}
				<a class={itemClass} href={links.cursorUrl}>
					<span>Add to Cursor</span>
					<ExternalLink class="ml-auto size-3.5" aria-hidden="true" />
				</a>
				<a class={itemClass} href={links.vscodeUrl}>
					<span>Add to VS Code</span>
					<ExternalLink class="ml-auto size-3.5" aria-hidden="true" />
				</a>
			{/if}
		</div>
	</details>
{/if}
