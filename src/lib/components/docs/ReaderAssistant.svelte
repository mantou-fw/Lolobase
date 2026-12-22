<script lang="ts">
	import { page } from '$app/state';
	import {
		ExternalLink,
		LifeBuoy,
		LoaderCircle,
		MessageCircle,
		Send,
		X
	} from '@lucide/svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import type {
		ReaderAskResult,
		ReaderHandoffResult
	} from '#lib/domain/reader/reader.types.js';

	interface Props {
		workspaceSlug: string;
		enabled: boolean;
		maxQuestionChars: number;
	}

	let { workspaceSlug, enabled, maxQuestionChars }: Props = $props();

	let open = $state(false);
	let question = $state('');
	let loading = $state(false);
	let error = $state('');
	let result = $state<ReaderAskResult | null>(null);
	let contact = $state('');
	let handoffLoading = $state(false);
	let handoffError = $state('');
	let handoffResult = $state<ReaderHandoffResult | null>(null);

	let askUrl = $derived(`/w/${encodeURIComponent(workspaceSlug)}/_api/reader/ask`);
	let handoffUrl = $derived(`/w/${encodeURIComponent(workspaceSlug)}/_api/reader/handoff`);
	let currentPagePath = $derived.by(() => {
		const prefix = `/w/${encodeURIComponent(workspaceSlug)}/`;
		const pathname = page.url.pathname;
		if (!pathname.startsWith(prefix)) return '';
		try {
			const raw = pathname
				.slice(prefix.length)
				.split('/')
				.filter(Boolean)
				.map((segment) => decodeURIComponent(segment))
				.join('/');
			return raw && !raw.startsWith('_') ? raw : '';
		} catch {
			return '';
		}
	});
	let currentPageUrl = $derived(`${page.url.pathname}${page.url.search}`);

	function resetConversation() {
		result = null;
		error = '';
		handoffError = '';
		handoffResult = null;
	}

	async function submitQuestion(event: SubmitEvent) {
		event.preventDefault();
		if (!enabled || loading) return;
		const trimmed = question.trim();
		if (!trimmed) {
			error = 'Please enter a question.';
			return;
		}
		loading = true;
		resetConversation();
		try {
			const response = await fetch(askUrl, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ question: trimmed })
			});
			let data: Record<string, unknown> | null = null;
			try {
				const parsed: unknown = await response.json();
				data =
					parsed && typeof parsed === 'object' && !Array.isArray(parsed)
						? (parsed as Record<string, unknown>)
						: null;
			} catch {
				data = null;
			}
			if (
				data &&
				typeof data.status === 'string' &&
				typeof data.handoffAvailable === 'boolean'
			) {
				result = data as unknown as ReaderAskResult;
				if (!response.ok && !result.message) {
					result = { ...result, message: 'Reader Assistant is temporarily unavailable.' };
				}
			} else if (data && typeof data.error === 'string') {
				error = data.error;
			} else {
				error = 'Reader Assistant is temporarily unavailable.';
			}
		} catch {
			error = 'Unable to reach the Reader Assistant. Please try again.';
		} finally {
			loading = false;
		}
	}

	async function submitHandoff() {
		if (handoffLoading) return;
		const trimmed = question.trim();
		if (!trimmed) {
			handoffError = 'A question is required before handing off.';
			return;
		}
		handoffLoading = true;
		handoffError = '';
		try {
			const response = await fetch(handoffUrl, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					question: trimmed,
					...(currentPagePath ? { pagePath: currentPagePath } : {}),
					...(currentPageUrl ? { pageUrl: currentPageUrl } : {}),
					...(contact.trim() ? { contact: contact.trim() } : {})
				})
			});
			let data: Record<string, unknown> | null = null;
			try {
				const parsed: unknown = await response.json();
				data =
					parsed && typeof parsed === 'object' && !Array.isArray(parsed)
						? (parsed as Record<string, unknown>)
						: null;
			} catch {
				data = null;
			}
			if (!response.ok || !data || typeof data.referenceId !== 'string') {
				handoffError =
					typeof data?.error === 'string'
						? data.error
						: 'Unable to create a handoff. Please try again.';
				return;
			}
			handoffResult = data as unknown as ReaderHandoffResult;
		} catch {
			handoffError = 'Unable to create a handoff. Please try again.';
		} finally {
			handoffLoading = false;
		}
	}
</script>

<div class="fixed right-4 bottom-4 z-40 flex flex-col items-end gap-2 sm:right-6 sm:bottom-6">
	{#if open}
		<section
			class="w-[min(92vw,24rem)] overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-xl"
			aria-label="Reader Assistant"
		>
			<header class="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
				<div class="flex min-w-0 items-center gap-2">
					<MessageCircle class="size-4 shrink-0 text-primary" />
					<h2 class="truncate text-sm font-semibold">Reader Assistant</h2>
				</div>
				<button
					type="button"
					class="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
					aria-label="Close Reader Assistant"
					onclick={() => (open = false)}
				>
					<X class="size-4" />
				</button>
			</header>

			<div class="max-h-[70vh] space-y-3 overflow-y-auto p-4">
				{#if !enabled}
					<p class="text-sm text-muted-foreground" role="status">
						Reader Assistant is not configured for this site. You can still browse the public
						documentation.
					</p>
				{:else}
					<form class="space-y-2" onsubmit={submitQuestion}>
						<label class="text-xs font-medium text-foreground" for="reader-question">
							Ask a question about these docs
						</label>
						<textarea
							id="reader-question"
							bind:value={question}
							maxlength={maxQuestionChars}
							rows="3"
							placeholder="How do I configure...?"
							class="w-full resize-none rounded-md border border-input bg-background px-2.5 py-2 text-sm text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
							disabled={loading}
						></textarea>
						<div class="flex items-center justify-between gap-2">
							<span class="text-[11px] text-muted-foreground">
								{question.length}/{maxQuestionChars}
							</span>
							<Button type="submit" size="sm" class="gap-1.5" disabled={loading || !question.trim()}>
								{#if loading}
									<LoaderCircle class="size-3.5 animate-spin" />
									Asking...
								{:else}
									<Send class="size-3.5" />
									Ask
								{/if}
							</Button>
						</div>
					</form>

					{#if error}
						<p class="text-sm text-destructive" role="alert">{error}</p>
					{/if}

					{#if result}
						<div class="space-y-3" role="status" aria-live="polite">
							{#if result.status === 'answered'}
								<div
									class="whitespace-pre-wrap rounded-lg border border-border bg-muted/40 p-3 text-sm leading-relaxed text-foreground"
								>
									{result.answer}
								</div>
								{#if result.citations.length > 0}
									<nav aria-label="Answer citations">
										<p class="mb-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
											Sources
										</p>
										<ul class="space-y-1">
											{#each result.citations as citation, index (citation.url)}
												<li>
													<a
														href={citation.url}
														class="inline-flex items-start gap-1.5 text-xs font-medium text-primary hover:underline"
													>
														<span>[{index + 1}]</span>
														<span>{citation.title}</span>
														<ExternalLink class="mt-0.5 size-3 shrink-0" />
													</a>
												</li>
											{/each}
										</ul>
									</nav>
								{/if}
							{:else}
								<p class="text-sm text-muted-foreground">
									{result.message ||
										(result.status === 'unavailable'
											? 'Reader Assistant is temporarily unavailable.'
											: 'No public documentation matched your question.')}
								</p>
							{/if}

							{#if result.status !== 'answered' && result.handoffAvailable}
								<div class="space-y-2 rounded-lg border border-border bg-muted/30 p-3">
									<div class="flex items-center gap-1.5 text-xs font-semibold text-foreground">
										<LifeBuoy class="size-3.5" />
										<span>Still need help?</span>
									</div>
									<p class="text-xs text-muted-foreground">
										Send this question to the team and we will follow up.
									</p>
									{#if !handoffResult}
										<label class="sr-only" for="reader-contact">Contact (optional)</label>
										<input
											id="reader-contact"
											bind:value={contact}
											maxlength={200}
											placeholder="Email or contact (optional)"
											class="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
											disabled={handoffLoading}
										/>
										{#if handoffError}
											<p class="text-xs text-destructive" role="alert">{handoffError}</p>
										{/if}
										<Button
											type="button"
											variant="secondary"
											size="sm"
											class="w-full gap-1.5"
											disabled={handoffLoading || !question.trim()}
											onclick={submitHandoff}
										>
											{#if handoffLoading}
												<LoaderCircle class="size-3.5 animate-spin" />
												Sending...
											{:else}
												<LifeBuoy class="size-3.5" />
												Hand off to team / open ticket
											{/if}
										</Button>
									{:else}
										<p class="text-xs text-foreground" role="status">
											Handoff recorded. Reference ID:
											<code class="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">
												{handoffResult.referenceId}
											</code>
										</p>
									{/if}
								</div>
							{/if}
						</div>
					{/if}
				{/if}
			</div>
		</section>
	{/if}

	<Button
		type="button"
		variant="outline"
		size="sm"
		class="gap-1.5 rounded-full shadow-lg"
		aria-label={enabled ? 'Open Reader Assistant' : 'Reader Assistant unavailable'}
		title={enabled ? 'Ask the public docs' : 'Reader Assistant is not configured for this site'}
		onclick={() => (open = !open)}
	>
		<MessageCircle class="size-4" />
		<span>{open ? 'Close Assistant' : 'Ask Docs'}</span>
	</Button>
</div>
