<script lang="ts">
	import { goto } from '$app/navigation';
	import { ArrowLeft, Columns2, Eye, GitPullRequest, Pencil, Save } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import MarkdownContent from '#lib/components/wiki/MarkdownContent.svelte';
	import { normalizePagePath, slugifyTitle } from '#lib/domain/page/page-path.js';
	import type { PublishState } from '#lib/domain/page/page.types.js';
	import { submitEditProposalCommand } from '#lib/remote/approvals.remote.js';
	import {
		createPageCommand,
		fetchPageByPath,
		previewMarkdown,
		updatePageCommand
	} from '#lib/remote/pages.remote.js';
	import EditorMetaPanel from './EditorMetaPanel.svelte';
	import EditorToolbar, { type FormatInsertion } from './EditorToolbar.svelte';

	interface Props {
		mode: 'create' | 'edit';
		initialPath?: string;
		folderPrefix?: string;
		initialTitle?: string;
		initialDescription?: string;
		initialIcon?: string;
		initialContent?: string;
		initialTags?: string[];
		initialPublishState?: PublishState;
		preferApproval?: boolean;
	}

	let {
		mode,
		initialPath = '',
		folderPrefix = '',
		initialTitle = '',
		initialDescription = '',
		initialIcon = '',
		initialContent = '',
		initialTags = [],
		initialPublishState = 'published',
		preferApproval = false
	}: Props = $props();

	let title = $state('');
	let path = $state('');
	let description = $state('');
	let icon = $state('');
	let content = $state('');
	let tags = $state<string[]>([]);
	let publishState = $state<PublishState>('published');
	let reason = $state('');

	let initialized = $state(false);
	let pathManuallyEdited = $state(false);
	let viewMode = $state<'write' | 'split' | 'preview'>('split');
	let previewHtml = $state('');
	let isSaving = $state(false);
	let textareaEl = $state<HTMLTextAreaElement | null>(null);

	$effect(() => {
		if (initialized) return;
		title = initialTitle;
		path = initialPath || (folderPrefix ? `${normalizePagePath(folderPrefix)}/` : '');
		description = initialDescription;
		icon = initialIcon;
		content = initialContent;
		tags = [...initialTags];
		publishState = initialPublishState;
		pathManuallyEdited = mode === 'edit' || Boolean(initialPath);
		initialized = true;
	});

	$effect(() => {
		if (mode !== 'create' || pathManuallyEdited) return;
		const slug = slugifyTitle(title);
		const prefix = normalizePagePath(folderPrefix);
		path = prefix ? (slug ? `${prefix}/${slug}` : `${prefix}/`) : slug;
	});

	$effect(() => {
		if (viewMode === 'write') return;
		const source = content;
		let cancelled = false;

		const timer = setTimeout(async () => {
			try {
				const rendered = await previewMarkdown({ content: source });
				if (!cancelled) previewHtml = rendered.html;
			} catch {
				// Ignore transient preview errors while typing
			}
		}, 180);

		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	});

	function handleToolbarInsert(insertion: FormatInsertion) {
		const el = textareaEl;
		const suffix = insertion.suffix ?? '';
		const placeholder = insertion.placeholder ?? '';

		if (!el) {
			content = `${content}\n${insertion.prefix}${placeholder}${suffix}`;
			return;
		}

		const start = el.selectionStart ?? content.length;
		const end = el.selectionEnd ?? content.length;
		const selected = content.slice(start, end) || placeholder;
		const nextText = `${content.slice(0, start)}${insertion.prefix}${selected}${suffix}${content.slice(end)}`;
		content = nextText;

		requestAnimationFrame(() => {
			el.focus();
			const cursorStart = start + insertion.prefix.length;
			el.setSelectionRange(cursorStart, cursorStart + selected.length);
		});
	}

	async function handleSave(event: SubmitEvent) {
		event.preventDefault();
		if (preferApproval && mode === 'edit') {
			await handleSubmitForApproval();
			return;
		}

		const normalizedPath = normalizePagePath(path);
		if (!title.trim()) {
			toast.error('Please enter a page title');
			return;
		}
		if (!normalizedPath) {
			toast.error('Please enter a valid page path');
			return;
		}

		isSaving = true;
		try {
			if (mode === 'create') {
				const created = await createPageCommand({
					path: normalizedPath,
					title: title.trim(),
					description: description.trim(),
					icon: icon.trim(),
					content,
					tags,
					publishState,
					reason: reason.trim() || 'Initial version'
				});
				toast.success(`Created /${created.path}`);
				await goto(`/${created.path}`);
			} else {
				const updated = await updatePageCommand({
					currentPath: initialPath,
					path: normalizedPath,
					title: title.trim(),
					description: description.trim(),
					icon: icon.trim(),
					content,
					tags,
					publishState,
					reason: reason.trim()
				});
				await fetchPageByPath(updated.path).refresh();
				toast.success(`Saved /${updated.path}`);
				await goto(`/${updated.path}`);
			}
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to save page');
		} finally {
			isSaving = false;
		}
	}

	async function handleSubmitForApproval() {
		if (mode !== 'edit' || !initialPath) return;
		if (!title.trim()) {
			toast.error('Please enter a page title');
			return;
		}

		isSaving = true;
		try {
			await submitEditProposalCommand({
				pagePath: initialPath,
				title: title.trim(),
				description: description.trim(),
				icon: icon.trim(),
				content,
				tags,
				publishState,
				reason: reason.trim() || 'Proposed edit'
			});
			toast.success('Edit submitted for approval');
			await goto('/_approvals');
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to submit edit proposal');
		} finally {
			isSaving = false;
		}
	}
</script>

<form onsubmit={handleSave} class="space-y-5">
	<div class="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
		<div class="flex items-center gap-3">
			<Button
				href={mode === 'edit' && initialPath ? `/${initialPath}` : '/'}
				variant="ghost"
				size="sm"
				class="gap-1.5"
			>
				<ArrowLeft class="size-4 shrink-0" />
				<span>Back</span>
			</Button>
			<h1 class="text-xl font-bold tracking-tight">
				{mode === 'create' ? 'Create New Page' : `Editing /${initialPath}`}
			</h1>
		</div>

		<div class="flex flex-wrap items-center gap-2">
			<div class="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
				<Button
					type="button"
					variant={viewMode === 'write' ? 'secondary' : 'ghost'}
					size="sm"
					class="h-7 gap-1 px-2.5 text-xs"
					onclick={() => (viewMode = 'write')}
				>
					<Pencil class="size-3.5 shrink-0" />
					<span>Write</span>
				</Button>
				<Button
					type="button"
					variant={viewMode === 'split' ? 'secondary' : 'ghost'}
					size="sm"
					class="hidden h-7 gap-1 px-2.5 text-xs md:inline-flex"
					onclick={() => (viewMode = 'split')}
				>
					<Columns2 class="size-3.5 shrink-0" />
					<span>Split</span>
				</Button>
				<Button
					type="button"
					variant={viewMode === 'preview' ? 'secondary' : 'ghost'}
					size="sm"
					class="h-7 gap-1 px-2.5 text-xs"
					onclick={() => (viewMode = 'preview')}
				>
					<Eye class="size-3.5 shrink-0" />
					<span>Preview</span>
				</Button>
			</div>

			{#if mode === 'edit'}
				<Button
					type="button"
					variant={preferApproval ? 'default' : 'outline'}
					size="sm"
					disabled={isSaving}
					class="gap-1.5"
					onclick={handleSubmitForApproval}
				>
					<GitPullRequest class="size-4 shrink-0" />
					<span>Submit for Approval</span>
				</Button>
			{/if}

			{#if !preferApproval || mode === 'create'}
				<Button type="submit" size="sm" disabled={isSaving} class="gap-1.5">
					<Save class="size-4 shrink-0" />
					<span>
						{isSaving ? 'Saving...' : mode === 'create' ? 'Create Page' : 'Save Changes'}
					</span>
				</Button>
			{/if}
		</div>
	</div>

	<div class="grid gap-6 lg:grid-cols-[1fr_300px]">
		<div class="min-w-0 space-y-4">
			<Input
				bind:value={title}
				placeholder="Page title..."
				class="h-12 text-xl font-semibold tracking-tight"
				required
			/>

			<div>
				{#if viewMode !== 'preview'}
					<EditorToolbar onInsert={handleToolbarInsert} />
				{/if}

				<div class="grid gap-4 {viewMode === 'split' ? 'md:grid-cols-2' : 'grid-cols-1'}">
					{#if viewMode !== 'preview'}
						<Textarea
							bind:ref={textareaEl}
							bind:value={content}
							placeholder="Write in GFM Markdown... Supports [[WikiLinks]], Mermaid, KaTeX ($...$), PlantUML, Kroki, and Excalidraw blocks."
							class="min-h-[480px] resize-y rounded-t-none font-mono text-sm leading-relaxed"
						/>
					{/if}

					{#if viewMode !== 'write'}
						<div class="min-h-[480px] overflow-auto rounded-lg border border-border bg-card p-5">
							{#if previewHtml}
								<MarkdownContent html={previewHtml} />
							{:else}
								<p class="text-sm text-muted-foreground">Live preview appears here...</p>
							{/if}
						</div>
					{/if}
				</div>
			</div>
		</div>

		<div>
			<EditorMetaPanel
				bind:path
				bind:description
				bind:icon
				bind:tags
				bind:publishState
				bind:reason
				isNew={mode === 'create'}
				onPathManualEdit={() => (pathManuallyEdited = true)}
			/>
		</div>
	</div>
</form>
