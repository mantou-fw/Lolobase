<script lang="ts">
	import { MessageSquarePlus } from '@lucide/svelte';
	import { mode } from 'mode-watcher';
	import { Button } from '#lib/components/ui/button/index.js';
	import { parseExcalidrawScene } from '#lib/domain/drawing/drawing.schema.js';
	import { renderExcalidrawSceneToSvg } from '#lib/domain/drawing/excalidraw-svg.js';
	import { fetchDrawingById } from '#lib/remote/drawings.remote.js';
	import { fetchKanbanBoardById } from '#lib/remote/kanban.remote.js';
	import { fetchNoteById } from '#lib/remote/notes.remote.js';

	interface Props {
		html: string;
		enableAnnotations?: boolean;
		onAnnotateSelection?: (quoteText: string) => void;
	}

	let { html, enableAnnotations = false, onAnnotateSelection }: Props = $props();

	let containerEl = $state<HTMLDivElement | null>(null);
	let selectedQuote = $state('');
	let floatingPos = $state<{ top: number; left: number } | null>(null);

	function createEl<K extends keyof HTMLElementTagNameMap>(
		tag: K,
		className?: string,
		textContent?: string
	): HTMLElementTagNameMap[K] {
		const node = document.createElement(tag);
		if (className) node.className = className;
		if (textContent !== undefined) node.textContent = textContent;
		return node;
	}

	function hardenSvgElement(root: Element): void {
		for (const forbidden of root.querySelectorAll('script, iframe, object, embed, foreignObject')) {
			forbidden.remove();
		}
		const elements = [root, ...root.querySelectorAll('*')];
		for (const element of elements) {
			for (const attr of [...element.attributes]) {
				const name = attr.name.toLowerCase();
				if (name.startsWith('on')) {
					element.removeAttribute(attr.name);
					continue;
				}
				if (
					(name === 'href' || name === 'xlink:href' || name === 'src') &&
					/^\s*javascript:/i.test(attr.value)
				) {
					element.removeAttribute(attr.name);
				}
			}
		}
	}

	function appendSafeSvg(container: HTMLElement, svgMarkup: string): boolean {
		try {
			const parsed = new DOMParser().parseFromString(svgMarkup, 'image/svg+xml');
			const root = parsed.documentElement;
			if (!root || root.nodeName.toLowerCase() !== 'svg' || parsed.querySelector('parsererror')) {
				container.appendChild(
					createEl('span', 'text-xs text-muted-foreground', 'Unable to render diagram.')
				);
				return false;
			}
			hardenSvgElement(root);
			container.appendChild(document.importNode(root, true));
			return true;
		} catch {
			container.appendChild(
				createEl('span', 'text-xs text-muted-foreground', 'Unable to render diagram.')
			);
			return false;
		}
	}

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
				const wrapper = createEl(
					'div',
					'my-4 overflow-x-auto rounded-lg border border-border bg-card p-4 text-center'
				);
				appendSafeSvg(wrapper, svg);
				block.replaceChildren(wrapper);
			} catch (err) {
				const msg = err instanceof Error ? err.message : 'Invalid Mermaid syntax';
				block.replaceChildren(
					createEl(
						'div',
						'my-4 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive',
						`Mermaid render error: ${msg}`
					)
				);
			}
		}
	}

	async function hydrateExcalidrawBlocks(root: HTMLElement) {
		const blocks = root.querySelectorAll<HTMLElement>('.wiki-excalidraw');
		if (blocks.length === 0) return;

		for (const block of blocks) {
			const rawDrawingId = block.dataset.drawingId;
			const drawingId = rawDrawingId?.startsWith('drawing:')
				? rawDrawingId.slice('drawing:'.length)
				: rawDrawingId;
			const encodedSource = block.dataset.excalidrawSource;

			try {
				if (drawingId) {
					const detail = await fetchDrawingById(drawingId);
					if (!detail) {
						block.replaceChildren(
							createEl(
								'div',
								'my-4 rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground',
								`Excalidraw drawing "${drawingId}" not found.`
							)
						);
						continue;
					}
					const svg = renderExcalidrawSceneToSvg(detail.scene);
					const card = createEl(
						'div',
						'my-4 overflow-hidden rounded-lg border border-border bg-card'
					);
					const header = createEl(
						'div',
						'flex items-center justify-between border-b border-border bg-muted/40 px-3 py-1.5 text-xs'
					);
					header.appendChild(createEl('span', 'font-medium text-foreground', detail.title));
					const link = createEl('a', 'text-primary hover:underline', 'Open in Canvas Studio');
					link.href = `/_draw/${encodeURIComponent(detail.id)}`;
					header.appendChild(link);
					const body = createEl('div', 'p-4');
					appendSafeSvg(body, svg);
					card.append(header, body);
					block.replaceChildren(card);
				} else if (encodedSource) {
					const rawJson = decodeBase64Utf8(encodedSource);
					const scene = parseExcalidrawScene(rawJson);
					const svg = renderExcalidrawSceneToSvg(scene);
					const wrapper = createEl(
						'div',
						'my-4 overflow-hidden rounded-lg border border-border bg-card p-4'
					);
					appendSafeSvg(wrapper, svg);
					block.replaceChildren(wrapper);
				}
			} catch {
				block.replaceChildren(
					createEl(
						'div',
						'my-4 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive',
						'Unable to render Excalidraw block.'
					)
				);
			}
		}
	}

	async function hydrateKanbanBlocks(root: HTMLElement) {
		const blocks = root.querySelectorAll<HTMLElement>('.wiki-kanban[data-kanban-board-id]');
		if (blocks.length === 0) return;

		for (const block of blocks) {
			const rawBoardId = block.dataset.kanbanBoardId;
			const boardId = rawBoardId?.startsWith('kanban_board:')
				? rawBoardId.slice('kanban_board:'.length)
				: rawBoardId;
			if (!boardId) continue;

			try {
				const data = await fetchKanbanBoardById(boardId);
				block.replaceChildren();
				if (!data) {
					block.appendChild(
						createEl(
							'div',
							'my-4 rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground',
							`Kanban board "${boardId}" not found in this workspace.`
						)
					);
					continue;
				}

				const card = createEl(
					'div',
					'not-prose my-4 overflow-hidden rounded-lg border border-border bg-card'
				);
				const header = createEl(
					'div',
					'flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2 text-xs'
				);
				const titleWrap = createEl('div', 'flex items-center gap-2 font-medium text-foreground');
				titleWrap.appendChild(createEl('span', undefined, data.board.icon || '📋'));
				titleWrap.appendChild(createEl('span', undefined, data.board.title));
				titleWrap.appendChild(
					createEl(
						'span',
						'rounded bg-secondary px-1.5 py-0.5 text-[10px] text-secondary-foreground',
						`${data.board.taskCount} tasks`
					)
				);

				const link = createEl('a', 'font-medium text-primary hover:underline', 'Open Kanban Board');
				link.href = `/_kanban/${encodeURIComponent(data.board.id)}`;
				header.append(titleWrap, link);

				const grid = createEl(
					'div',
					'grid gap-2.5 overflow-x-auto p-3 sm:grid-cols-2 lg:grid-cols-4'
				);

				for (const col of data.board.columns) {
					const colTasks = data.tasks
						.filter((task) => task.columnId === col.id)
						.sort((a, b) => a.position - b.position);
					const colEl = createEl(
						'div',
						'min-w-[180px] rounded-md border border-border bg-muted/25 p-2'
					);
					const colHead = createEl(
						'div',
						'mb-2 flex items-center justify-between text-xs font-semibold text-foreground'
					);
					colHead.appendChild(createEl('span', 'truncate', col.title));
					colHead.appendChild(
						createEl(
							'span',
							'rounded bg-background px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground',
							String(colTasks.length)
						)
					);
					colEl.appendChild(colHead);

					if (colTasks.length === 0) {
						colEl.appendChild(
							createEl('p', 'py-2 text-[11px] text-muted-foreground', 'No tasks')
						);
					} else {
						const list = createEl('div', 'space-y-1.5');
						for (const task of colTasks.slice(0, 5)) {
							const item = createEl(
								'a',
								'block rounded border border-border bg-background px-2 py-1.5 text-xs transition-colors hover:border-primary/40'
							);
							item.href = `/_kanban/${encodeURIComponent(data.board.id)}?task=${encodeURIComponent(task.id)}`;
							item.appendChild(createEl('div', 'truncate font-medium text-foreground', task.title));
							const meta = [task.priority.toUpperCase()];
							if (task.dueDate) meta.push(task.dueDate);
							if (task.assigneeName) meta.push(task.assigneeName);
							item.appendChild(
								createEl('div', 'mt-0.5 truncate text-[10px] text-muted-foreground', meta.join(' · '))
							);
							list.appendChild(item);
						}
						if (colTasks.length > 5) {
							list.appendChild(
								createEl(
									'p',
									'pt-1 text-[10px] text-muted-foreground',
									`+${colTasks.length - 5} more tasks`
								)
							);
						}
						colEl.appendChild(list);
					}
					grid.appendChild(colEl);
				}

				card.append(header, grid);
				block.appendChild(card);
			} catch {
				block.replaceChildren(
					createEl(
						'div',
						'my-4 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive',
						'Unable to render Kanban board embed.'
					)
				);
			}
		}
	}

	async function hydrateNoteBlocks(root: HTMLElement) {
		const blocks = root.querySelectorAll<HTMLElement>('.wiki-note[data-note-id]');
		if (blocks.length === 0) return;

		for (const block of blocks) {
			const rawNoteId = block.dataset.noteId;
			const noteId = rawNoteId?.startsWith('note:')
				? rawNoteId.slice('note:'.length)
				: rawNoteId;
			if (!noteId) continue;

			try {
				const note = await fetchNoteById(noteId);
				block.replaceChildren();
				if (!note) {
					block.appendChild(
						createEl(
							'div',
							'my-4 rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground',
							`Note "${noteId}" not found in this workspace.`
						)
					);
					continue;
				}

				const card = createEl(
					'div',
					'not-prose my-4 overflow-hidden rounded-lg border border-border bg-card'
				);
				const header = createEl(
					'div',
					'flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2 text-xs'
				);
				const titleWrap = createEl('div', 'flex items-center gap-2 font-medium text-foreground');
				titleWrap.appendChild(createEl('span', undefined, note.isDaily ? '📅' : '📝'));
				titleWrap.appendChild(createEl('span', undefined, note.title || 'Untitled Note'));
				if (note.checklistTotal > 0) {
					titleWrap.appendChild(
						createEl(
							'span',
							'rounded bg-secondary px-1.5 py-0.5 text-[10px] text-secondary-foreground',
							`${note.checklistCompleted}/${note.checklistTotal} done`
						)
					);
				}
				const link = createEl('a', 'font-medium text-primary hover:underline', 'Open Note');
				link.href = `/_notes?id=${encodeURIComponent(note.id)}`;
				header.append(titleWrap, link);

				const body = createEl('div', 'space-y-2 p-3 text-xs text-muted-foreground');
				body.appendChild(
					createEl('p', 'line-clamp-3 text-foreground/90', note.excerpt || 'Empty note')
				);
				if (note.tags.length > 0) {
					const tagsWrap = createEl('div', 'flex flex-wrap gap-1');
					for (const tag of note.tags) {
						tagsWrap.appendChild(
							createEl('span', 'rounded border border-border px-1.5 py-0.5 text-[10px]', `#${tag}`)
						);
					}
					body.appendChild(tagsWrap);
				}

				card.append(header, body);
				block.appendChild(card);
			} catch {
				block.replaceChildren(
					createEl(
						'div',
						'my-4 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive',
						'Unable to render embedded note.'
					)
				);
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
		void hydrateKanbanBlocks(el);
		void hydrateNoteBlocks(el);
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
