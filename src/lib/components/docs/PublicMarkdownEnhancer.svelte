<script lang="ts">
	import { mode } from 'mode-watcher';
	import { hardenSvgElement } from '#lib/components/wiki/svg-sanitize.js';
	import { MERMAID_INIT_OPTIONS } from '#lib/domain/diagram/mermaid-config.js';
	import {
		enhancePublicMarkdown,
		type MarkdownEnhancerHandle
	} from './markdown-enhancer.js';

	interface Props {
		html: string;
	}

	let { html }: Props = $props();
	let containerEl = $state<HTMLDivElement | null>(null);
	let mermaidCounter = 0;

	async function renderMermaid(source: string): Promise<string> {
		// Mermaid 12 is CSP-safe under `script-src 'self'` (no eval/new Function);
		// its SVG output is still treated as untrusted and hardened by the enhancer.
		const { default: mermaid } = await import('mermaid');
		mermaid.initialize({
			...MERMAID_INIT_OPTIONS,
			theme: mode.current === 'dark' ? 'dark' : 'default'
		});
		mermaidCounter += 1;
		const renderId = `public-mermaid-${mermaidCounter}-${Math.random().toString(36).slice(2, 8)}`;
		try {
			const { svg } = await mermaid.render(renderId, source);
			document.getElementById(`d${renderId}`)?.remove();
			return svg;
		} catch (error) {
			document.getElementById(`d${renderId}`)?.remove();
			throw error;
		}
	}

	$effect(() => {
		const el = containerEl;
		// Re-run whenever Svelte replaces the server-rendered content.
		void html;
		if (!el) return;
		const handle: MarkdownEnhancerHandle = enhancePublicMarkdown(el, {
			renderMermaid,
			hardenSvg: (root) => hardenSvgElement(root)
		});
		return () => handle.destroy();
	});
</script>

<div bind:this={containerEl} class="wiki-prose">
	<!-- Sanitized server-side by markdown.service.ts before it reaches this component. -->
	{@html html}
</div>
