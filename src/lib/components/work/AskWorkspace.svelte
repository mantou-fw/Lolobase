<script lang="ts">
	import { ArrowUp, Bookmark, BookmarkCheck, Copy, Link2, Plus, Search, X } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import type { WorkAnswer, WorkSource } from '#lib/domain/work/work.js';
	import { askWork, saveQuestion } from '#lib/remote/work.remote.js';

	let { date, saved, createTask }: {
		date: string;
		saved: string[];
		createTask?: (source: WorkSource) => void;
	} = $props();

	const suggestions = ['What’s overdue?', 'What changed recently?', 'What needs review?'];
	let question = $state('');
	let answer = $state<WorkAnswer | null>(null);
	let busy = $state(false);
	let saving = $state(false);
	let error = $state('');
	let request = 0;
	let input: HTMLInputElement;
	let pinned = $derived(answer && saved.includes(answer.question));

	export async function ask(text: string) {
		if (busy || !text.trim()) return;
		const currentRequest = ++request;
		question = text.trim();
		busy = true;
		answer = null;
		error = '';
		input?.scrollIntoView({ block: 'nearest' });
		try {
			const result = await askWork({
				question, date, mine: false, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone
			});
			if (request === currentRequest) answer = result;
		} catch {
			if (request === currentRequest) error = 'Could not read the workspace. Check your connection and ask again.';
		} finally {
			if (request === currentRequest) busy = false;
		}
	}

	export function clearAnswer() {
		request++;
		busy = false;
		answer = null;
		error = '';
		question = '';
	}

	async function toggleSave() {
		if (!answer || saving) return;
		saving = true;
		try {
			await saveQuestion({ question: answer.question, save: !pinned });
		} catch {
			toast.error('Could not update saved questions');
		} finally {
			saving = false;
		}
	}

	async function copyAnswer() {
		if (!answer) return;
		try {
			const citations = answer.evidence.map(({ source }, i) =>
				`[${i + 1}] ${source.title} · ${new URL(source.href, location.origin).href}`);
			await navigator.clipboard.writeText([answer.question, answer.summary, '', ...citations].join('\n'));
			toast.success('Answer and source links copied');
		} catch {
			toast.error('Clipboard unavailable. Select the text to copy it.');
		}
	}
</script>

<section aria-label="Ask the workspace" class="space-y-2">
	<form
		class="flex items-center gap-3 rounded-xl border border-input py-2 pr-2 pl-4 transition-colors focus-within:border-foreground"
		onsubmit={(event) => { event.preventDefault(); void ask(question); }}
	>
		<Search class="size-5 shrink-0 text-muted-foreground" />
		<input
			bind:this={input}
			bind:value={question}
			aria-label="Ask the workspace"
			placeholder="Ask your workspace"
			class="h-9 min-w-0 flex-1 scroll-mt-20 text-base outline-none placeholder:text-muted-foreground"
			maxlength={200} required readonly={busy}
		/>
		{#if question && !busy}
			<Button variant="ghost" size="icon-sm" aria-label="Clear question" onclick={() => { clearAnswer(); input.focus(); }}><X /></Button>
		{/if}
		<Button type="submit" size="icon" disabled={!question.trim() || busy} aria-label="Ask"><ArrowUp /></Button>
	</form>

	{#if !answer && !busy}
		<div class="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
			{#each suggestions as suggestion (suggestion)}
				<button class="py-1 text-left underline-offset-4 hover:text-foreground hover:underline" onclick={() => ask(suggestion)}>
					{suggestion}
				</button>
			{/each}
		</div>
	{/if}
	{#if error}<p role="alert" class="text-sm text-destructive">{error}</p>{/if}
	{#if busy}
		<p role="status" class="py-3 text-sm text-muted-foreground">Checking workspace sources…</p>
	{:else if answer}
		<div class="space-y-3 border-b pt-3 pb-5">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<h2 class="min-w-0 text-lg font-semibold wrap-anywhere">{answer.question}</h2>
				<div class="flex flex-wrap gap-1">
					<Button size="sm" variant="ghost" disabled={saving} aria-pressed={Boolean(pinned)} onclick={toggleSave}>
						{#if pinned}<BookmarkCheck /> Unsave{:else}<Bookmark /> Save question{/if}
					</Button>
					{#if answer.matches}
						<Button size="sm" variant="ghost" onclick={copyAnswer}><Copy /> Copy answer</Button>
					{/if}
				</div>
			</div>
			<p role="status" class="max-w-prose leading-7 wrap-anywhere whitespace-pre-line">{answer.summary}</p>
			{#if answer.matches}
				<p class="text-xs text-muted-foreground">
					{answer.evidence.length} of {answer.matches} matching {answer.matches === 1 ? 'source' : 'sources'} · Local workspace
				</p>
				<ol class="divide-y">
					{#each answer.evidence as { source, excerpt, related }, i (source.id)}
						<li class="flex gap-3 py-3 text-sm">
							<span class="pt-0.5 text-xs text-muted-foreground tabular-nums">[{i + 1}]</span>
							<div class="min-w-0 flex-1 space-y-1">
								<div class="flex flex-wrap items-center justify-between gap-1">
									<a class="font-semibold underline-offset-4 hover:underline" href={source.href}>{source.title}</a>
									{#if createTask && source.kind !== 'task'}
										<Button size="xs" variant="outline" onclick={() => createTask?.(source)}>
											<Plus /> Follow up
										</Button>
									{/if}
								</div>
								<p class="line-clamp-3 max-w-prose text-muted-foreground">{excerpt}</p>
								{#if related.length}
									<div class="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-xs">
										<Link2 class="size-4 text-muted-foreground" aria-label="Related work" />
										{#each related as other (other.id)}
											<a href={other.href} class="max-w-full truncate underline decoration-muted-foreground/60 underline-offset-4">{other.title}</a>
										{/each}
									</div>
								{/if}
							</div>
						</li>
					{/each}
				</ol>
			{/if}
		</div>
	{/if}
</section>
