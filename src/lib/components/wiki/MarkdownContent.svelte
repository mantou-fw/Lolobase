<script lang="ts">
	import { MessageSquarePlus } from '@lucide/svelte';
	import { mode } from 'mode-watcher';
	import { Button } from '#lib/components/ui/button/index.js';
	import { parseExcalidrawScene } from '#lib/domain/drawing/drawing.schema.js';
	import { renderExcalidrawSceneToSvg } from '#lib/domain/drawing/excalidraw-svg.js';
	import { fetchDrawingById } from '#lib/remote/drawings.remote.js';

	interface Props {
		html: string;
		enableAnnotations?: boolean;
		onAnnotateSelection?: (quoteText: string) => void;
	}

	let { html, enableAnnotations = false, onAnnotateSelection }: Props = $props();

	let containerEl = $state<HTMLDivElement | null>(null);
	let selectedQuote = $state('');
	let floatingPos = $state<{ top: number; left: number } | null>(null);

	function decodeBase64Utf8(encoded: string): string {
		const binary = atob(encoded);
		const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
		return new TextDecoder().decode(bytes);
	}

	async function hydrateMermaidBlocks(root: HTMLElement, isDark: boolean) {
		const blocks = root.querySelectorAll<HTMLElement>('.wiki-mermaid[data-diagram-source]');
		if (blocks.length === 0) return;

		const { default: mermaid } = await import('mermaid');
		mermaid.initialize({
			startOnLoad: false,
			securityLevel: 'strict',
			theme: isDark ? 'dark' : 'default'
		});

		for (let idx = 0; idx < blocks.length; idx++) {
			const block = blocks[idx];
			const encoded = block.dataset.diagramSource;
			if (!encoded) continue;
			try {
				const source = decodeBase64Utf8(encoded);
				const renderId = `mermaid-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`;
				const { svg } = await mermaid.render(renderId, source);
				block.innerHTML = `<div class="my-4 overflow-x-auto rounded-lg border border-border bg-card p-4 text-center">${svg}</div>`;
			} catch (err) {
				const msg = err instanceof Error ? err.message : 'Invalid Mermaid syntax';
				block.innerHTML = `<div class="my-4 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive">Mermaid render error: ${msg}</div>`;
			}
		}
	}

	async function hydrateExcalidrawBlocks(root: HTMLElement) {
		const blocks = root.querySelectorAll<HTMLElement>('.wiki-excalidraw');
		if (blocks.length === 0) return;

		for (const block of blocks) {
			const drawingId = block.dataset.drawingId;
			const encodedSource = block.dataset.excalidrawSource;

			try {
				if (drawingId) {
					const detail = await fetchDrawingById(drawingId);
					if (!detail) {
						block.innerHTML = `<div class="my-4 rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">Excalidraw drawing "${drawingId}" not found.</div>`;
						continue;
					}
					const svg = renderExcalidrawSceneToSvg(detail.scene);
					block.innerHTML = `<div class="my-4 overflow-hidden rounded-lg border border-border bg-card">
						<div class="flex items-center justify-between border-b border-border bg-muted/40 px-3 py-1.5 text-xs">
							<span class="font-medium text-foreground">${detail.title}</span>
							<a href="/_draw/${encodeURIComponent(detail.id)}" class="text-primary hover:underline">Open in Canvas Studio</a>
						</div>
						<div class="p-4">${svg}</div>
					</div>`;
				} else if (encodedSource) {
					const rawJson = decodeBase64Utf8(encodedSource);
					const scene = parseExcalidrawScene(rawJson);
					const svg = renderExcalidrawSceneToSvg(scene);
					block.innerHTML = `<div class="my-4 overflow-hidden rounded-lg border border-border bg-card p-4">${svg}</div>`;
				}
			} catch {
				block.innerHTML = `<div class="my-4 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive">Unable to render Excalidraw block.</div>`;
			}
		}
	}

	function enhanceKrokiBlocks(root: HTMLElement) {
		const blocks = root.querySelectorAll<HTMLElement>('.wiki-kroki');
		for (const block of blocks) {
			if (block.dataset.enhanced === '1') continue;
			block.dataset.enhanced = '1';
			const diagramType = block.dataset.diagramType || 'diagram';
			block.className =
				'wiki-diagram wiki-kroki my-4 overflow-hidden rounded-lg border border-border bg-card';
			const header = document.createElement('div');
			header.className =
				'flex items-center justify-between border-b border-border bg-muted/40 px-3 py-1 text-[11px] font-medium text-muted-foreground uppercase tracking-wider';
			header.textContent = diagramType;
			const body = document.createElement('div');
			body.className = 'overflow-x-auto bg-white p-4 dark:bg-zinc-900/60';
			while (block.firstChild) {
				body.appendChild(block.firstChild);
			}
			block.appendChild(header);
			block.appendChild(body);
		}
	}

	$effect(() => {
		const el = containerEl;
		const currentHtml = html;
		const isDark = mode.current === 'dark';
		if (!el) return;

		// Ensure DOM reflects latest HTML before hydrating diagrams
		void currentHtml;
		enhanceKrokiBlocks(el);
		void hydrateMermaidBlocks(el, isDark);
		void hydrateExcalidrawBlocks(el);
	});

	function handleSelectionChange() {
		if (!enableAnnotations || !containerEl) return;
		const selection = window.getSelection();
		if (!selection || selection.isCollapsed) {
			selectedQuote = '';
			floatingPos = null;
			return;
		}

		const text = selection.toString().trim().replace(/\s+/g, ' ');
		if (text.length < 3 || text.length > 400) {
			selectedQuote = '';
			floatingPos = null;
			return;
		}

		const range = selection.getRangeAt(0);
		if (!containerEl.contains(range.commonAncestorContainer)) {
			selectedQuote = '';
			floatingPos = null;
			return;
		}

		const rangeRect = range.getBoundingClientRect();
		const hostRect = containerEl.getBoundingClientRect();
		selectedQuote = text;
		floatingPos = {
			top: Math.max(0, rangeRect.top - hostRect.top - 42),
			left: Math.max(0, Math.min(hostRect.width - 170, rangeRect.left - hostRect.left))
		};
	}

	function triggerAnnotate() {
		if (!selectedQuote) return;
		onAnnotateSelection?.(selectedQuote);
		selectedQuote = '';
		floatingPos = null;
		window.getSelection()?.removeAllRanges();
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="relative" onmouseup={handleSelectionChange}>
	{#if enableAnnotations && selectedQuote && floatingPos}
		<div
			class="absolute z-20"
			style:top={`${floatingPos.top}px`}
			style:left={`${floatingPos.left}px`}
		>
			<Button type="button" size="sm" class="h-8 gap-1.5 shadow-md" onclick={triggerAnnotate}>
				<MessageSquarePlus class="size-3.5" />
				Annotate selection
			</Button>
		</div>
	{/if}

	<div bind:this={containerEl} class="wiki-prose">
		<!-- Sanitized server-side in markdown.service.ts -->
		{@html html}
	</div>
</div>
