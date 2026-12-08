<script lang="ts">
	import { goto } from '$app/navigation';
	import {
		Maximize2,
		RefreshCw,
		Search,
		SlidersHorizontal,
		ZoomIn,
		ZoomOut
	} from '@lucide/svelte';
	import { onMount } from 'svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import type { KnowledgeGraph } from '#lib/domain/graph/graph.types.js';

	interface Props {
		graph: KnowledgeGraph;
	}

	interface SimNode {
		id: string;
		path: string;
		title: string;
		tags: string[];
		degree: number;
		radius: number;
		x: number;
		y: number;
		vx: number;
		vy: number;
	}

	let { graph }: Props = $props();

	const VIEW_W = 960;
	const VIEW_H = 540;
	const CENTER_X = VIEW_W / 2;
	const CENTER_Y = VIEW_H / 2;

	let svgEl = $state<SVGSVGElement | null>(null);
	let simNodes = $state<SimNode[]>([]);
	let hoveredPath = $state<string | null>(null);
	let draggingPath = $state<string | null>(null);
	let isPanning = $state(false);
	let showControls = $state(false);

	let filterText = $state('');
	let showOrphans = $state(true);
	let repelStrength = $state(4200);
	let linkDistance = $state(135);

	let panX = $state(0);
	let panY = $state(0);
	let zoom = $state(1);

	let dragStartClient = { x: 0, y: 0 };
	let didDragMove = false;
	let panStart = { x: 0, y: 0, panX: 0, panY: 0 };
	let simulationAlpha = 1;

	function seedNodesFromGraph(g: KnowledgeGraph): SimNode[] {
		const count = Math.max(1, g.nodes.length);
		const existing = new Map(simNodes.map((n) => [n.path, n]));

		return g.nodes.map((node, index) => {
			const prev = existing.get(node.path);
			const degree = node.inboundCount + node.outboundCount;
			const radius = Math.min(20, 7 + degree * 1.6);
			const angle = (index / count) * Math.PI * 2;
			const spread = Math.min(200, 70 + count * 14);
			return {
				id: node.id,
				path: node.path,
				title: node.title,
				tags: node.tags,
				degree,
				radius,
				x: prev ? prev.x : CENTER_X + Math.cos(angle) * spread,
				y: prev ? prev.y : CENTER_Y + Math.sin(angle) * spread,
				vx: prev ? prev.vx : 0,
				vy: prev ? prev.vy : 0
			};
		});
	}

	$effect(() => {
		simNodes = seedNodesFromGraph(graph);
		simulationAlpha = 1;
	});

	let visiblePathSet = $derived.by(() => {
		const q = filterText.trim().toLowerCase();
		const set = new Set<string>();
		for (const node of simNodes) {
			if (!showOrphans && node.degree === 0) continue;
			if (q) {
				const matches =
					node.title.toLowerCase().includes(q) ||
					node.path.toLowerCase().includes(q) ||
					node.tags.some((t) => t.toLowerCase().includes(q));
				if (!matches) continue;
			}
			set.add(node.path);
		}
		return set;
	});

	let nodeByPath = $derived(new Map(simNodes.map((n) => [n.path, n])));

	let highlightedPaths = $derived.by(() => {
		if (!hoveredPath) return new Set<string>();
		const neighbors = new Set<string>([hoveredPath]);
		for (const edge of graph.edges) {
			if (edge.sourcePath === hoveredPath) neighbors.add(edge.targetPath);
			if (edge.targetPath === hoveredPath) neighbors.add(edge.sourcePath);
		}
		return neighbors;
	});

	function stepPhysics() {
		if (simNodes.length === 0) return;
		if (simulationAlpha < 0.008 && !draggingPath) return;

		const nodes = simNodes;
		const count = nodes.length;
		const map = new Map(nodes.map((n) => [n.path, n]));

		// 1. Repulsion (Coulomb) + gentle center gravity
		for (let i = 0; i < count; i++) {
			const a = nodes[i];
			if (!visiblePathSet.has(a.path)) continue;

			a.vx += (CENTER_X - a.x) * 0.004 * simulationAlpha;
			a.vy += (CENTER_Y - a.y) * 0.004 * simulationAlpha;

			for (let j = i + 1; j < count; j++) {
				const b = nodes[j];
				if (!visiblePathSet.has(b.path)) continue;

				const dx = b.x - a.x;
				const dy = b.y - a.y;
				const distSq = dx * dx + dy * dy + 16;
				const dist = Math.sqrt(distSq);
				const force = (repelStrength / distSq) * simulationAlpha;
				const fx = (dx / dist) * force;
				const fy = (dy / dist) * force;

				a.vx -= fx;
				a.vy -= fy;
				b.vx += fx;
				b.vy += fy;
			}
		}

		// 2. Spring attraction along edges (Hooke)
		for (const edge of graph.edges) {
			if (!visiblePathSet.has(edge.sourcePath) || !visiblePathSet.has(edge.targetPath)) continue;
			const source = map.get(edge.sourcePath);
			const target = map.get(edge.targetPath);
			if (!source || !target) continue;

			const dx = target.x - source.x;
			const dy = target.y - source.y;
			const dist = Math.hypot(dx, dy) || 1;
			const delta = dist - linkDistance;
			const spring = delta * 0.035 * simulationAlpha;
			const fx = (dx / dist) * spring;
			const fy = (dy / dist) * spring;

			source.vx += fx;
			source.vy += fy;
			target.vx -= fx;
			target.vy -= fy;
		}

		// 3. Integrate velocities with damping
		const damping = 0.82;
		for (const node of nodes) {
			if (node.path === draggingPath) {
				node.vx = 0;
				node.vy = 0;
				continue;
			}
			node.vx *= damping;
			node.vy *= damping;
			node.x += Math.max(-22, Math.min(22, node.vx));
			node.y += Math.max(-22, Math.min(22, node.vy));
		}

		if (!draggingPath) {
			simulationAlpha *= 0.992;
		}
	}

	onMount(() => {
		let frameId = 0;
		const loop = () => {
			stepPhysics();
			frameId = requestAnimationFrame(loop);
		};
		frameId = requestAnimationFrame(loop);
		return () => cancelAnimationFrame(frameId);
	});

	function clientToWorld(clientX: number, clientY: number): { x: number; y: number } {
		if (!svgEl) return { x: CENTER_X, y: CENTER_Y };
		const rect = svgEl.getBoundingClientRect();
		const svgX = ((clientX - rect.left) / rect.width) * VIEW_W;
		const svgY = ((clientY - rect.top) / rect.height) * VIEW_H;
		return {
			x: (svgX - panX) / zoom,
			y: (svgY - panY) / zoom
		};
	}

	function handleNodePointerDown(event: PointerEvent, path: string) {
		event.stopPropagation();
		draggingPath = path;
		didDragMove = false;
		dragStartClient = { x: event.clientX, y: event.clientY };
		simulationAlpha = Math.max(simulationAlpha, 0.55);
		(event.currentTarget as Element).setPointerCapture(event.pointerId);
	}

	function handleCanvasPointerDown(event: PointerEvent) {
		if (draggingPath) return;
		isPanning = true;
		panStart = { x: event.clientX, y: event.clientY, panX, panY };
	}

	function handlePointerMove(event: PointerEvent) {
		if (draggingPath) {
			const moved = Math.hypot(
				event.clientX - dragStartClient.x,
				event.clientY - dragStartClient.y
			);
			if (moved > 4) didDragMove = true;
			const target = nodeByPath.get(draggingPath);
			if (target) {
				const world = clientToWorld(event.clientX, event.clientY);
				target.x = world.x;
				target.y = world.y;
				simulationAlpha = Math.max(simulationAlpha, 0.45);
			}
			return;
		}

		if (isPanning && svgEl) {
			const rect = svgEl.getBoundingClientRect();
			const dx = ((event.clientX - panStart.x) / rect.width) * VIEW_W;
			const dy = ((event.clientY - panStart.y) / rect.height) * VIEW_H;
			panX = panStart.panX + dx;
			panY = panStart.panY + dy;
		}
	}

	function handlePointerUp() {
		draggingPath = null;
		isPanning = false;
	}

	function handleNodeClick(path: string) {
		if (didDragMove) return;
		goto(`/${path}`);
	}

	function handleWheel(event: WheelEvent) {
		event.preventDefault();
		const factor = event.deltaY < 0 ? 1.12 : 0.89;
		const nextZoom = Math.max(0.35, Math.min(3, zoom * factor));
		if (!svgEl) {
			zoom = nextZoom;
			return;
		}
		const rect = svgEl.getBoundingClientRect();
		const cursorX = ((event.clientX - rect.left) / rect.width) * VIEW_W;
		const cursorY = ((event.clientY - rect.top) / rect.height) * VIEW_H;
		const ratio = nextZoom / zoom;
		panX = cursorX - (cursorX - panX) * ratio;
		panY = cursorY - (cursorY - panY) * ratio;
		zoom = nextZoom;
	}

	function resetView() {
		panX = 0;
		panY = 0;
		zoom = 1;
	}

	function reheatSimulation() {
		simulationAlpha = 1;
	}
</script>

<div class="relative overflow-hidden rounded-xl border border-border bg-card">
	<!-- Top Floating Toolbar -->
	<div
		class="pointer-events-none absolute top-3 right-3 left-3 z-10 flex flex-wrap items-center justify-between gap-2"
	>
		<div class="pointer-events-auto relative w-56 sm:w-64">
			<Search
				class="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
			/>
			<Input
				bind:value={filterText}
				placeholder="Filter nodes or tags..."
				class="h-8 bg-background/90 pl-8 text-xs backdrop-blur-sm"
			/>
		</div>

		<div
			class="pointer-events-auto flex items-center gap-1 rounded-lg border border-border bg-background/90 p-1 backdrop-blur-sm"
		>
			<Button
				type="button"
				variant="ghost"
				size="icon"
				class="size-7"
				onclick={() => (zoom = Math.min(3, zoom * 1.2))}
				aria-label="Zoom in"
				title="Zoom in"
			>
				<ZoomIn class="size-3.5" />
			</Button>
			<Button
				type="button"
				variant="ghost"
				size="icon"
				class="size-7"
				onclick={() => (zoom = Math.max(0.35, zoom * 0.83))}
				aria-label="Zoom out"
				title="Zoom out"
			>
				<ZoomOut class="size-3.5" />
			</Button>
			<Button
				type="button"
				variant="ghost"
				size="icon"
				class="size-7"
				onclick={resetView}
				aria-label="Reset zoom and pan"
				title="Reset view"
			>
				<Maximize2 class="size-3.5" />
			</Button>
			<Button
				type="button"
				variant="ghost"
				size="icon"
				class="size-7"
				onclick={reheatSimulation}
				aria-label="Reheat physics simulation"
				title="Re-run physics layout"
			>
				<RefreshCw class="size-3.5" />
			</Button>
			<Button
				type="button"
				variant={showControls ? 'secondary' : 'ghost'}
				size="icon"
				class="size-7"
				onclick={() => (showControls = !showControls)}
				aria-label="Toggle graph physics settings"
				title="Graph physics settings"
			>
				<SlidersHorizontal class="size-3.5" />
			</Button>
		</div>
	</div>

	<!-- Obsidian-style Collapsible Physics Controls -->
	{#if showControls}
		<div
			class="absolute top-14 right-3 z-10 w-60 space-y-3 rounded-lg border border-border bg-popover/95 p-3.5 text-xs shadow-lg backdrop-blur-md"
		>
			<div class="flex items-center justify-between">
				<Label class="text-xs">Show orphan pages</Label>
				<Switch bind:checked={showOrphans} />
			</div>

			<div class="space-y-1">
				<div class="flex items-center justify-between text-muted-foreground">
					<span>Repel force</span>
					<span class="font-mono">{repelStrength}</span>
				</div>
				<input
					type="range"
					min="1200"
					max="9000"
					step="200"
					bind:value={repelStrength}
					oninput={reheatSimulation}
					class="w-full accent-primary"
				/>
			</div>

			<div class="space-y-1">
				<div class="flex items-center justify-between text-muted-foreground">
					<span>Link distance</span>
					<span class="font-mono">{linkDistance}px</span>
				</div>
				<input
					type="range"
					min="70"
					max="260"
					step="10"
					bind:value={linkDistance}
					oninput={reheatSimulation}
					class="w-full accent-primary"
				/>
			</div>
		</div>
	{/if}

	<!-- Interactive Force-Directed SVG Canvas -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<svg
		bind:this={svgEl}
		role="application"
		aria-label="Interactive force-directed knowledge graph"
		viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
		class="h-[520px] w-full touch-none select-none {isPanning
			? 'cursor-grabbing'
			: 'cursor-grab'}"
		onpointerdown={handleCanvasPointerDown}
		onpointermove={handlePointerMove}
		onpointerup={handlePointerUp}
		onpointerleave={handlePointerUp}
		onwheel={handleWheel}
	>
		<defs>
			<pattern id="graph-dot-grid" width="24" height="24" patternUnits="userSpaceOnUse">
				<circle cx="1" cy="1" r="0.8" class="fill-border/70" />
			</pattern>
		</defs>

		<rect width={VIEW_W} height={VIEW_H} fill="url(#graph-dot-grid)" />

		<g transform={`translate(${panX}, ${panY}) scale(${zoom})`}>
			{#each graph.edges as edge (`${edge.sourcePath}->${edge.targetPath}`)}
				{#if visiblePathSet.has(edge.sourcePath) && visiblePathSet.has(edge.targetPath)}
					{@const from = nodeByPath.get(edge.sourcePath)}
					{@const to = nodeByPath.get(edge.targetPath)}
					{#if from && to}
						{@const isHot =
							hoveredPath !== null &&
							(edge.sourcePath === hoveredPath || edge.targetPath === hoveredPath)}
						{@const isDimmed = hoveredPath !== null && !isHot}
						<line
							x1={from.x}
							y1={from.y}
							x2={to.x}
							y2={to.y}
							class="transition-opacity {isHot
								? 'stroke-primary opacity-90'
								: isDimmed
									? 'stroke-border opacity-15'
									: 'stroke-muted-foreground/45 opacity-80'}"
							stroke-width={isHot ? 2 : 1.15}
						/>
					{/if}
				{/if}
			{/each}

			{#each simNodes as node (node.id)}
				{#if visiblePathSet.has(node.path)}
					{@const isHovered = hoveredPath === node.path}
					{@const isNeighbor = highlightedPaths.has(node.path)}
					{@const isDimmed = hoveredPath !== null && !isNeighbor}
					<g
						role="button"
						tabindex="0"
						class="cursor-pointer transition-opacity {isDimmed ? 'opacity-20' : 'opacity-100'}"
						onpointerdown={(e) => handleNodePointerDown(e, node.path)}
						onmouseenter={() => (hoveredPath = node.path)}
						onmouseleave={() => {
							if (hoveredPath === node.path) hoveredPath = null;
						}}
						onclick={() => handleNodeClick(node.path)}
						onkeydown={(e) => {
							if (e.key === 'Enter' || e.key === ' ') {
								e.preventDefault();
								goto(`/${node.path}`);
							}
						}}
					>
						{#if isHovered}
							<circle
								cx={node.x}
								cy={node.y}
								r={node.radius + 6}
								class="fill-primary/20"
							/>
						{/if}
						<circle
							cx={node.x}
							cy={node.y}
							r={node.radius}
							class={isHovered
								? 'fill-primary stroke-background'
								: node.degree > 0
									? 'fill-primary/80 stroke-background'
									: 'fill-muted-foreground/60 stroke-background'}
							stroke-width="2"
						/>
						<text
							x={node.x}
							y={node.y + node.radius + 14}
							text-anchor="middle"
							class="pointer-events-none fill-foreground text-[11px] font-medium"
						>
							{node.title.length > 26 ? `${node.title.slice(0, 26)}...` : node.title}
						</text>
					</g>
				{/if}
			{/each}
		</g>
	</svg>

	<!-- Bottom Hint Bar -->
	<div
		class="flex items-center justify-between border-t border-border bg-muted/30 px-3.5 py-1.5 text-[11px] text-muted-foreground"
	>
		<span>Drag nodes to rearrange · Drag background to pan · Scroll to zoom · Click node to open</span>
		<span class="font-mono">{Math.round(zoom * 100)}%</span>
	</div>
</div>
