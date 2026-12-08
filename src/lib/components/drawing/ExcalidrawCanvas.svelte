<script lang="ts">
	import {
		ArrowRight,
		Circle,
		Copy,
		Diamond,
		Download,
		Minus,
		MousePointer2,
		Pencil,
		Redo2,
		Save,
		Square,
		Trash2,
		Type,
		Undo2,
		Upload
	} from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import {
		createEmptyExcalidrawScene,
		parseExcalidrawScene
	} from '#lib/domain/drawing/drawing.schema.js';
	import type {
		DrawingTool,
		ExcalidrawElement,
		ExcalidrawScene
	} from '#lib/domain/drawing/drawing.types.js';
	import { renderExcalidrawSceneToSvg } from '#lib/domain/drawing/excalidraw-svg.js';

	interface Props {
		drawingId?: string;
		initialTitle: string;
		initialDescription?: string;
		initialScene?: ExcalidrawScene;
		onSave: (payload: { title: string; description: string; sceneJson: string }) => Promise<void>;
	}

	let {
		drawingId = '',
		initialTitle,
		initialDescription = '',
		initialScene,
		onSave
	}: Props = $props();

	const CANVAS_W = 1080;
	const CANVAS_H = 600;

	const STROKE_COLORS = ['#1e293b', '#e2e8f0', '#ef4444', '#f59e0b', '#10b981', '#3b82f6', '#8b5cf6'];
	const FILL_COLORS = ['transparent', '#fee2e2', '#fef3c7', '#d1fae5', '#dbeafe', '#ede9fe', '#27272a'];

	let title = $state('');
	let description = $state('');
	let elements = $state<ExcalidrawElement[]>([]);
	let initialized = $state(false);

	let activeTool = $state<DrawingTool>('rectangle');
	let strokeColor = $state('#3b82f6');
	let backgroundColor = $state('transparent');
	let strokeWidth = $state(2);
	let selectedId = $state<string | null>(null);

	let undoStack = $state<ExcalidrawElement[][]>([]);
	let redoStack = $state<ExcalidrawElement[][]>([]);
	let isSaving = $state(false);

	let svgEl = $state<SVGSVGElement | null>(null);
	let importInput = $state<HTMLInputElement | null>(null);
	let draftElement = $state<ExcalidrawElement | null>(null);
	let dragOffset = $state<{ x: number; y: number } | null>(null);
	let pendingTextPos = $state<{ x: number; y: number } | null>(null);
	let pendingTextValue = $state('');

	$effect(() => {
		if (initialized) return;
		title = initialTitle;
		description = initialDescription;
		elements = initialScene ? $state.snapshot(initialScene.elements) : [];
		initialized = true;
	});

	function snapshotHistory() {
		undoStack = [...undoStack.slice(-39), $state.snapshot(elements)];
		redoStack = [];
	}

	function handleUndo() {
		if (undoStack.length === 0) return;
		const previous = undoStack[undoStack.length - 1];
		redoStack = [...redoStack, $state.snapshot(elements)];
		undoStack = undoStack.slice(0, -1);
		elements = previous;
		selectedId = null;
	}

	function handleRedo() {
		if (redoStack.length === 0) return;
		const next = redoStack[redoStack.length - 1];
		undoStack = [...undoStack, $state.snapshot(elements)];
		redoStack = redoStack.slice(0, -1);
		elements = next;
		selectedId = null;
	}

	function buildScene(): ExcalidrawScene {
		const base = createEmptyExcalidrawScene();
		return {
			...base,
			elements: $state.snapshot(elements)
		};
	}

	function getCanvasPoint(event: PointerEvent): { x: number; y: number } {
		if (!svgEl) return { x: 0, y: 0 };
		const rect = svgEl.getBoundingClientRect();
		return {
			x: Math.round(((event.clientX - rect.left) / rect.width) * CANVAS_W),
			y: Math.round(((event.clientY - rect.top) / rect.height) * CANVAS_H)
		};
	}

	function handleCanvasPointerDown(event: PointerEvent) {
		const pt = getCanvasPoint(event);

		if (activeTool === 'select') {
			selectedId = null;
			return;
		}

		if (activeTool === 'text') {
			pendingTextPos = pt;
			pendingTextValue = '';
			return;
		}

		const id = `el-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
		if (activeTool === 'freedraw') {
			draftElement = {
				id,
				type: 'freedraw',
				x: pt.x,
				y: pt.y,
				width: 0,
				height: 0,
				strokeColor,
				backgroundColor: 'transparent',
				strokeWidth,
				opacity: 100,
				points: [[0, 0]]
			};
			return;
		}

		if (activeTool === 'line' || activeTool === 'arrow') {
			draftElement = {
				id,
				type: activeTool,
				x: pt.x,
				y: pt.y,
				width: 0,
				height: 0,
				strokeColor,
				backgroundColor: 'transparent',
				strokeWidth,
				opacity: 100,
				points: [
					[0, 0],
					[1, 1]
				]
			};
			return;
		}

		draftElement = {
			id,
			type: activeTool,
			x: pt.x,
			y: pt.y,
			width: 1,
			height: 1,
			strokeColor,
			backgroundColor,
			strokeWidth,
			opacity: 100
		};
	}

	function handleElementPointerDown(event: PointerEvent, el: ExcalidrawElement) {
		if (activeTool !== 'select') return;
		event.stopPropagation();
		selectedId = el.id;
		const pt = getCanvasPoint(event);
		dragOffset = { x: pt.x - el.x, y: pt.y - el.y };
		snapshotHistory();
	}

	function handleCanvasPointerMove(event: PointerEvent) {
		const pt = getCanvasPoint(event);

		if (activeTool === 'select' && selectedId && dragOffset) {
			elements = elements.map((el) =>
				el.id === selectedId
					? { ...el, x: pt.x - dragOffset!.x, y: pt.y - dragOffset!.y }
					: el
			);
			return;
		}

		if (!draftElement) return;

		if (draftElement.type === 'freedraw') {
			const relX = pt.x - draftElement.x;
			const relY = pt.y - draftElement.y;
			const pts = draftElement.points ?? [[0, 0]];
			draftElement = {
				...draftElement,
				points: [...pts, [relX, relY]]
			};
			return;
		}

		if (draftElement.type === 'line' || draftElement.type === 'arrow') {
			const dx = pt.x - draftElement.x;
			const dy = pt.y - draftElement.y;
			draftElement = {
				...draftElement,
				width: dx,
				height: dy,
				points: [
					[0, 0],
					[dx, dy]
				]
			};
			return;
		}

		draftElement = {
			...draftElement,
			width: pt.x - draftElement.x,
			height: pt.y - draftElement.y
		};
	}

	function handleCanvasPointerUp() {
		dragOffset = null;
		if (!draftElement) return;

		const finalized = draftElement;
		draftElement = null;

		const hasSize =
			finalized.type === 'freedraw'
				? (finalized.points?.length ?? 0) > 2
				: Math.abs(finalized.width) > 4 || Math.abs(finalized.height) > 4;

		if (!hasSize) return;

		snapshotHistory();
		elements = [...elements, finalized];
		selectedId = finalized.id;
	}

	function commitPendingText(event: SubmitEvent) {
		event.preventDefault();
		if (!pendingTextPos || !pendingTextValue.trim()) {
			pendingTextPos = null;
			return;
		}
		snapshotHistory();
		const textEl: ExcalidrawElement = {
			id: `el-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
			type: 'text',
			x: pendingTextPos.x,
			y: pendingTextPos.y,
			width: pendingTextValue.trim().length * 10,
			height: 24,
			strokeColor,
			backgroundColor: 'transparent',
			strokeWidth: 1,
			opacity: 100,
			fontSize: 18,
			text: pendingTextValue.trim()
		};
		elements = [...elements, textEl];
		selectedId = textEl.id;
		pendingTextPos = null;
		pendingTextValue = '';
	}

	function deleteSelected() {
		if (!selectedId) return;
		snapshotHistory();
		elements = elements.filter((el) => el.id !== selectedId);
		selectedId = null;
	}

	function clearCanvas() {
		if (elements.length === 0) return;
		snapshotHistory();
		elements = [];
		selectedId = null;
	}

	function handleKeydown(event: KeyboardEvent) {
		if (pendingTextPos) return;
		const tag = (event.target as HTMLElement | null)?.tagName;
		if (tag === 'INPUT' || tag === 'TEXTAREA') return;

		if ((event.key === 'Delete' || event.key === 'Backspace') && selectedId) {
			event.preventDefault();
			deleteSelected();
		} else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
			event.preventDefault();
			if (event.shiftKey) handleRedo();
			else handleUndo();
		}
	}

	async function handleSaveClick() {
		if (!title.trim()) {
			toast.error('Please enter a title for your drawing');
			return;
		}
		isSaving = true;
		try {
			await onSave({
				title: title.trim(),
				description: description.trim(),
				sceneJson: JSON.stringify(buildScene())
			});
		} finally {
			isSaving = false;
		}
	}

	function exportExcalidrawFile() {
		const json = JSON.stringify(buildScene(), null, 2);
		const blob = new Blob([json], { type: 'application/json' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = `${(title || 'drawing').toLowerCase().replace(/\s+/g, '-')}.excalidraw`;
		a.click();
		URL.revokeObjectURL(url);
	}

	function exportSvgFile() {
		const svg = renderExcalidrawSceneToSvg(buildScene());
		const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = `${(title || 'drawing').toLowerCase().replace(/\s+/g, '-')}.svg`;
		a.click();
		URL.revokeObjectURL(url);
	}

	async function handleImportExcalidraw(files: FileList | null) {
		const file = files?.[0];
		if (!file) return;
		try {
			const text = await file.text();
			const parsed = parseExcalidrawScene(text);
			snapshotHistory();
			elements = parsed.elements;
			toast.success(`Imported ${parsed.elements.length} element(s) from ${file.name}`);
		} catch {
			toast.error('Invalid .excalidraw JSON file');
		} finally {
			if (importInput) importInput.value = '';
		}
	}

	async function copyEmbedMarkdown() {
		if (!drawingId) {
			toast.error('Save the drawing first to get an embeddable ID');
			return;
		}
		const snippet = `\`\`\`excalidraw\n${drawingId}\n\`\`\``;
		await navigator.clipboard.writeText(snippet);
		toast.success('Copied Excalidraw Markdown embed block');
	}

	const toolButtons: Array<{ tool: DrawingTool; label: string; icon: typeof Square }> = [
		{ tool: 'select', label: 'Select', icon: MousePointer2 },
		{ tool: 'rectangle', label: 'Rectangle', icon: Square },
		{ tool: 'ellipse', label: 'Ellipse', icon: Circle },
		{ tool: 'diamond', label: 'Diamond', icon: Diamond },
		{ tool: 'arrow', label: 'Arrow', icon: ArrowRight },
		{ tool: 'line', label: 'Line', icon: Minus },
		{ tool: 'freedraw', label: 'Pencil', icon: Pencil },
		{ tool: 'text', label: 'Text', icon: Type }
	];

	let renderList = $derived(draftElement ? [...elements, draftElement] : elements);
</script>

<svelte:window onkeydown={handleKeydown} />

<div class="space-y-4">
	<!-- Top Metadata & Action Bar -->
	<div class="flex flex-wrap items-center justify-between gap-3">
		<div class="flex min-w-0 flex-1 flex-wrap items-center gap-2">
			<Input bind:value={title} placeholder="Drawing title..." class="h-9 max-w-xs font-semibold" />
			<Input
				bind:value={description}
				placeholder="Optional description..."
				class="h-9 max-w-sm text-xs"
			/>
		</div>

		<div class="flex flex-wrap items-center gap-1.5">
			<input
				bind:this={importInput}
				type="file"
				accept=".excalidraw,.json"
				class="hidden"
				onchange={(e) => handleImportExcalidraw(e.currentTarget.files)}
			/>
			<Button variant="outline" size="sm" class="h-8 gap-1.5 text-xs" onclick={() => importInput?.click()}>
				<Upload class="size-3.5" />
				Import .excalidraw
			</Button>
			<Button variant="outline" size="sm" class="h-8 gap-1.5 text-xs" onclick={exportExcalidrawFile}>
				<Download class="size-3.5" />
				.excalidraw
			</Button>
			<Button variant="outline" size="sm" class="h-8 gap-1.5 text-xs" onclick={exportSvgFile}>
				<Download class="size-3.5" />
				SVG
			</Button>
			{#if drawingId}
				<Button variant="outline" size="sm" class="h-8 gap-1.5 text-xs" onclick={copyEmbedMarkdown}>
					<Copy class="size-3.5" />
					Copy Embed
				</Button>
			{/if}
			<Button size="sm" class="h-8 gap-1.5 text-xs" disabled={isSaving} onclick={handleSaveClick}>
				<Save class="size-3.5" />
				{isSaving ? 'Saving...' : 'Save Canvas'}
			</Button>
		</div>
	</div>

	<!-- Drawing Tools & Style Bar -->
	<div class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-2">
		<div class="flex flex-wrap items-center gap-1">
			{#each toolButtons as item (item.tool)}
				{@const Icon = item.icon}
				<Button
					type="button"
					variant={activeTool === item.tool ? 'default' : 'ghost'}
					size="sm"
					class="h-8 gap-1.5 px-2.5 text-xs"
					onclick={() => (activeTool = item.tool)}
				>
					<Icon class="size-3.5" />
					<span class="hidden sm:inline">{item.label}</span>
				</Button>
			{/each}
		</div>

		<div class="flex flex-wrap items-center gap-3">
			<div class="flex items-center gap-1">
				<span class="text-[11px] text-muted-foreground">Stroke:</span>
				{#each STROKE_COLORS as color (color)}
					<button
						type="button"
						onclick={() => (strokeColor = color)}
						class="size-5 rounded-full border transition-transform {strokeColor === color
							? 'scale-110 ring-2 ring-primary ring-offset-1'
							: 'border-border'}"
						style:background-color={color}
						aria-label={`Stroke color ${color}`}
					></button>
				{/each}
			</div>

			<div class="flex items-center gap-1">
				<span class="text-[11px] text-muted-foreground">Fill:</span>
				{#each FILL_COLORS as color (color)}
					<button
						type="button"
						onclick={() => (backgroundColor = color)}
						class="size-5 rounded-full border transition-transform {backgroundColor === color
							? 'scale-110 ring-2 ring-primary ring-offset-1'
							: 'border-border'}"
						style:background-color={color === 'transparent' ? undefined : color}
						title={color === 'transparent' ? 'No fill' : color}
						aria-label={`Fill color ${color}`}
					>
						{#if color === 'transparent'}
							<span class="block h-full w-full rounded-full bg-[linear-gradient(135deg,transparent_45%,#ef4444_45%,#ef4444_55%,transparent_55%)]"></span>
						{/if}
					</button>
				{/each}
			</div>

			<div class="flex items-center gap-1">
				{#each [1, 2, 4] as w (w)}
					<Button
						type="button"
						variant={strokeWidth === w ? 'secondary' : 'ghost'}
						size="sm"
						class="h-7 px-2 font-mono text-[11px]"
						onclick={() => (strokeWidth = w)}
					>
						{w}px
					</Button>
				{/each}
			</div>

			<div class="flex items-center gap-1 border-l border-border pl-2">
				<Button
					type="button"
					variant="ghost"
					size="icon"
					class="size-7"
					disabled={undoStack.length === 0}
					onclick={handleUndo}
					aria-label="Undo"
				>
					<Undo2 class="size-3.5" />
				</Button>
				<Button
					type="button"
					variant="ghost"
					size="icon"
					class="size-7"
					disabled={redoStack.length === 0}
					onclick={handleRedo}
					aria-label="Redo"
				>
					<Redo2 class="size-3.5" />
				</Button>
				<Button
					type="button"
					variant="ghost"
					size="icon"
					class="size-7 text-destructive hover:text-destructive"
					disabled={!selectedId}
					onclick={deleteSelected}
					aria-label="Delete selected shape"
				>
					<Trash2 class="size-3.5" />
				</Button>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					class="h-7 px-2 text-xs text-muted-foreground"
					onclick={clearCanvas}
				>
					Clear
				</Button>
			</div>
		</div>
	</div>

	<!-- Interactive Vector Canvas -->
	<div class="relative overflow-hidden rounded-xl border border-border bg-card">
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<svg
			bind:this={svgEl}
			role="application"
			aria-label="Excalidraw-compatible vector drawing canvas"
			viewBox={`0 0 ${CANVAS_W} ${CANVAS_H}`}
			class="h-[560px] w-full touch-none select-none {activeTool === 'select'
				? 'cursor-default'
				: 'cursor-crosshair'}"
			onpointerdown={handleCanvasPointerDown}
			onpointermove={handleCanvasPointerMove}
			onpointerup={handleCanvasPointerUp}
			onpointerleave={handleCanvasPointerUp}
		>
			<defs>
				<pattern id="canvas-grid" width="24" height="24" patternUnits="userSpaceOnUse">
					<path
						d="M 24 0 L 0 0 0 24"
						fill="none"
						class="stroke-border/40"
						stroke-width="0.75"
					/>
				</pattern>
			</defs>

			<rect width={CANVAS_W} height={CANVAS_H} fill="url(#canvas-grid)" />

			{#each renderList as el, idx (el.id)}
				{@const isSelected = el.id === selectedId}
				{@const fill = el.backgroundColor && el.backgroundColor !== 'transparent' ? el.backgroundColor : 'none'}
				<!-- svelte-ignore a11y_no_static_element_interactions -->
				<g
					class={activeTool === 'select' ? 'cursor-move' : ''}
					onpointerdown={(e) => handleElementPointerDown(e, el)}
				>
					{#if el.type === 'rectangle'}
						<rect
							x={Math.min(el.x, el.x + el.width)}
							y={Math.min(el.y, el.y + el.height)}
							width={Math.abs(el.width)}
							height={Math.abs(el.height)}
							rx="6"
							{fill}
							stroke={el.strokeColor}
							stroke-width={el.strokeWidth}
							stroke-dasharray={isSelected ? '5 3' : undefined}
						/>
					{:else if el.type === 'ellipse'}
						<ellipse
							cx={el.x + el.width / 2}
							cy={el.y + el.height / 2}
							rx={Math.abs(el.width) / 2}
							ry={Math.abs(el.height) / 2}
							{fill}
							stroke={el.strokeColor}
							stroke-width={el.strokeWidth}
							stroke-dasharray={isSelected ? '5 3' : undefined}
						/>
					{:else if el.type === 'diamond'}
						{@const cx = el.x + el.width / 2}
						{@const cy = el.y + el.height / 2}
						<polygon
							points={`${cx},${el.y} ${el.x + el.width},${cy} ${cx},${el.y + el.height} ${el.x},${cy}`}
							{fill}
							stroke={el.strokeColor}
							stroke-width={el.strokeWidth}
							stroke-linejoin="round"
							stroke-dasharray={isSelected ? '5 3' : undefined}
						/>
					{:else if el.type === 'line' || el.type === 'arrow'}
						{@const pts = el.points && el.points.length >= 2 ? el.points : [[0, 0], [el.width, el.height]]}
						{@const d = pts.map(([px, py], i) => `${i === 0 ? 'M' : 'L'} ${el.x + px} ${el.y + py}`).join(' ')}
						{#if el.type === 'arrow'}
							<defs>
								<marker
									id={`live-arrow-${idx}`}
									viewBox="0 0 10 10"
									refX="8"
									refY="5"
									markerWidth="7"
									markerHeight="7"
									orient="auto-start-reverse"
								>
									<path d="M 0 0 L 10 5 L 0 10 z" fill={el.strokeColor} />
								</marker>
							</defs>
						{/if}
						<path
							{d}
							fill="none"
							stroke={el.strokeColor}
							stroke-width={el.strokeWidth}
							stroke-linecap="round"
							marker-end={el.type === 'arrow' ? `url(#live-arrow-${idx})` : undefined}
						/>
					{:else if el.type === 'freedraw' && el.points && el.points.length > 1}
						{@const d = el.points.map(([px, py], i) => `${i === 0 ? 'M' : 'L'} ${el.x + px} ${el.y + py}`).join(' ')}
						<path
							{d}
							fill="none"
							stroke={el.strokeColor}
							stroke-width={el.strokeWidth}
							stroke-linecap="round"
							stroke-linejoin="round"
						/>
					{:else if el.type === 'text'}
						<text
							x={el.x}
							y={el.y + (el.fontSize || 18)}
							fill={el.strokeColor}
							font-size={el.fontSize || 18}
							class="font-sans"
						>
							{el.text}
						</text>
					{/if}
				</g>
			{/each}
		</svg>

		{#if pendingTextPos}
			<form
				onsubmit={commitPendingText}
				class="absolute top-4 left-4 z-20 flex items-center gap-2 rounded-lg border border-border bg-popover p-2 shadow-lg"
			>
				<Input
					bind:value={pendingTextValue}
					placeholder="Type label text..."
					class="h-8 w-56 text-sm"
					autofocus
				/>
				<Button type="submit" size="sm" class="h-8 text-xs">Place Text</Button>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					class="h-8 text-xs"
					onclick={() => (pendingTextPos = null)}
				>
					Cancel
				</Button>
			</form>
		{/if}
	</div>
</div>
