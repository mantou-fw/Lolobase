<script lang="ts">
	import {
		ArrowDown,
		ArrowUp,
		CornerDownLeft,
		LoaderCircle,
		Search,
		X
	} from '@lucide/svelte';
	import HighlightedText from '#lib/components/search/HighlightedText.svelte';
	import {
		buildSearchApiUrl,
		buildSearchClickPayload,
		buildSearchClickUrl,
		buildSearchResultHref,
		collectHighlightTerms,
		decodeSearchResponse,
		moveActiveIndex,
		resolveSearchModalStrings,
		resolveShortcutHint,
		SEARCH_MODAL_DEBOUNCE_MS,
		type PublicSearchModalResult
	} from '#lib/domain/search/search-modal.js';

	interface Props {
		workspaceSlug: string;
		/** Active manifest version (preserved on anchor jumps and search filters). */
		version?: string;
		/** Active manifest navigation tab, when the current page belongs to one. */
		tab?: string;
		/** Reserved locale filter forwarded to the search API (future-ready). */
		lang?: string;
		open?: boolean;
		/** Override the UI locale; defaults to the browser language. */
		locale?: string;
		/** Navigation seam (tests inject a spy; production assigns the URL). */
		navigate?: (href: string) => void;
		fetchImpl?: typeof fetch;
	}

	let {
		workspaceSlug,
		version = '',
		tab = '',
		lang = '',
		open = $bindable(false),
		locale = '',
		navigate = (href: string) => {
			window.location.assign(href);
		},
		fetchImpl = (...args: Parameters<typeof fetch>) => fetch(...args)
	}: Props = $props();

	let dialogEl = $state<HTMLDivElement | null>(null);
	let inputEl = $state<HTMLInputElement | null>(null);
	let query = $state('');
	let results = $state<PublicSearchModalResult[]>([]);
	let status = $state<'idle' | 'loading' | 'success' | 'error'>('idle');
	let errorMessage = $state('');
	let activeIndex = $state(-1);
	let retryToken = $state(0);
	let browserLocale = $state('');
	let browserPlatform = $state('');
	let lastFocused: HTMLElement | null = null;
	/** Monotonic request id: stale responses (or aborted requests) never win. */
	let requestCounter = 0;

	let strings = $derived(resolveSearchModalStrings(locale || browserLocale));
	let shortcutHint = $derived(resolveShortcutHint(browserPlatform));
	let highlightTerms = $derived(collectHighlightTerms(query));
	let hasQuery = $derived(query.trim().length > 0);
	let activeOptionId = $derived(
		activeIndex >= 0 && activeIndex < results.length
			? `public-search-option-${activeIndex}`
			: undefined
	);

	$effect(() => {
		browserLocale = navigator.language ?? '';
		browserPlatform = `${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`;
	});

	// Global shortcut: Ctrl/Cmd+K opens (and focuses) the dialog; Escape closes.
	$effect(() => {
		function onWindowKeydown(event: KeyboardEvent) {
			const isShortcut =
				(event.metaKey || event.ctrlKey) &&
				!event.altKey &&
				!event.shiftKey &&
				event.key.toLowerCase() === 'k';
			if (isShortcut) {
				event.preventDefault();
				openDialog();
				return;
			}
			if (event.key === 'Escape' && open) {
				event.preventDefault();
				closeDialog();
			}
		}
		window.addEventListener('keydown', onWindowKeydown);
		return () => window.removeEventListener('keydown', onWindowKeydown);
	});

	// 120ms debounced search against the T-16 public hybrid endpoint. The
	// cleanup aborts the previous request so out-of-order responses cannot
	// overwrite newer results.
	$effect(() => {
		void retryToken;
		const trimmed = query.trim();
		const slug = workspaceSlug;
		const contextVersion = version;
		const contextTab = tab;
		const contextLang = lang;
		const fallbackError = strings.error;

		if (!open || !trimmed) {
			results = [];
			status = 'idle';
			errorMessage = '';
			activeIndex = -1;
			return;
		}

		const controller = new AbortController();
		const requestId = ++requestCounter;
		status = 'loading';
		errorMessage = '';

		const timer = setTimeout(async () => {
			try {
				const response = await fetchImpl(
					buildSearchApiUrl(slug, {
						query: trimmed,
						version: contextVersion,
						tab: contextTab,
						lang: contextLang
					}),
					{ headers: { Accept: 'application/json' }, signal: controller.signal }
				);
				if (controller.signal.aborted || requestId !== requestCounter) return;
				const decoded = decodeSearchResponse(await response.json().catch(() => null));
				if (controller.signal.aborted || requestId !== requestCounter) return;
				if (!response.ok || decoded.error) {
					status = 'error';
					errorMessage = decoded.error && decoded.error !== 'invalid_response' ? decoded.error : fallbackError;
					results = [];
					activeIndex = -1;
					return;
				}
				results = decoded.results;
				status = 'success';
				activeIndex = decoded.results.length > 0 ? 0 : -1;
			} catch {
				if (controller.signal.aborted || requestId !== requestCounter) return;
				status = 'error';
				errorMessage = fallbackError;
				results = [];
				activeIndex = -1;
			}
		}, SEARCH_MODAL_DEBOUNCE_MS);

		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	});

	// Keep the active option visible while arrowing through long result lists.
	$effect(() => {
		if (!open || activeIndex < 0) return;
		const option = document.getElementById(`public-search-option-${activeIndex}`);
		option?.scrollIntoView?.({ block: 'nearest' });
	});

	function openDialog(): void {
		if (!open) {
			lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
			open = true;
			return;
		}
		// Already open (e.g. Ctrl/Cmd+K pressed again): refocus the combobox.
		inputEl?.focus();
		inputEl?.select();
	}

	// Focus the combobox as soon as the dialog is in the DOM; guarded by `open`
	// so a pending focus can never run after the dialog closed.
	$effect(() => {
		if (!open) return;
		inputEl?.focus();
		inputEl?.select();
	});

	function closeDialog(): void {
		open = false;
		query = '';
		results = [];
		status = 'idle';
		errorMessage = '';
		activeIndex = -1;
		requestCounter += 1;
		// Restore focus immediately: the trigger lives outside the dialog, so it
		// is focusable even before the closing render commits.
		lastFocused?.focus?.();
		lastFocused = null;
	}

	function retry(): void {
		retryToken += 1;
	}

	function selectResult(result: PublicSearchModalResult, index: number): void {
		const href = buildSearchResultHref(workspaceSlug, result, { version });
		const payload = buildSearchClickPayload(result, index + 1, query);
		// Fire-and-forget: click tracking must never block navigation.
		void fetchImpl(buildSearchClickUrl(workspaceSlug), {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(payload),
			keepalive: true
		}).catch(() => undefined);
		navigate(href);
		closeDialog();
	}

	function onInputKeydown(event: KeyboardEvent): void {
		if (event.key === 'ArrowDown') {
			event.preventDefault();
			activeIndex = moveActiveIndex(activeIndex, results.length, 1);
		} else if (event.key === 'ArrowUp') {
			event.preventDefault();
			activeIndex = moveActiveIndex(activeIndex, results.length, -1);
		} else if (event.key === 'Enter') {
			event.preventDefault();
			const result = results[activeIndex];
			if (result) selectResult(result, activeIndex);
		} else if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			closeDialog();
		}
	}

	function onBackdropClick(event: MouseEvent): void {
		if (event.target === event.currentTarget) closeDialog();
	}

	// Lightweight focus trap: native Tab order stays inside the modal.
	function onDialogKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Tab' || !dialogEl) return;
		const focusable = Array.from(
			dialogEl.querySelectorAll<HTMLElement>(
				'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
			)
		);
		if (focusable.length === 0) return;
		const first = focusable[0];
		const last = focusable[focusable.length - 1];
		if (event.shiftKey && document.activeElement === first) {
			event.preventDefault();
			last.focus();
		} else if (!event.shiftKey && document.activeElement === last) {
			event.preventDefault();
			first.focus();
		}
	}
</script>

{#if open}
	<div
		class="fixed inset-0 z-50 flex items-start justify-center bg-black/40 px-4 pt-[10vh] backdrop-blur-sm"
		onclick={onBackdropClick}
		role="presentation"
	>
		<div
			bind:this={dialogEl}
			role="dialog"
			aria-modal="true"
			aria-labelledby="public-search-dialog-title"
			tabindex="-1"
			class="w-full max-w-xl overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl"
			onkeydown={onDialogKeydown}
		>
			<h2 id="public-search-dialog-title" class="sr-only">{strings.dialogLabel}</h2>

			<div class="flex items-center gap-2 border-b border-border px-3">
				<Search class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
				<input
					bind:this={inputEl}
					bind:value={query}
					type="text"
					role="combobox"
					aria-expanded={open}
					aria-controls={results.length > 0 ? 'public-search-results' : undefined}
					aria-activedescendant={activeOptionId}
					aria-autocomplete="list"
					aria-label={strings.inputLabel}
					placeholder={strings.inputPlaceholder}
					autocomplete="off"
					spellcheck="false"
					enterkeyhint="go"
					class="h-11 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
					onkeydown={onInputKeydown}
				/>
				<kbd class="hidden rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground sm:inline">
					{shortcutHint}
				</kbd>
				<button
					type="button"
					class="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
					aria-label={strings.closeSearch}
					onclick={closeDialog}
				>
					<X class="size-4" />
				</button>
			</div>

			<div class="max-h-[60vh] overflow-y-auto p-2">
				{#if !hasQuery}
					<p class="px-3 py-6 text-center text-sm text-muted-foreground">{strings.hint}</p>
				{:else if status === 'loading'}
					<p
						class="flex items-center justify-center gap-2 px-3 py-6 text-sm text-muted-foreground"
						role="status"
					>
						<LoaderCircle class="size-4 animate-spin" aria-hidden="true" />
						{strings.loading}
					</p>
				{:else if status === 'error'}
					<div class="px-3 py-6 text-center" role="alert">
						<p class="text-sm text-destructive">{errorMessage}</p>
						<button
							type="button"
							class="mt-2 rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted"
							onclick={retry}
						>
							{strings.retry}
						</button>
					</div>
				{:else if results.length === 0}
					<p class="px-3 py-6 text-center text-sm text-muted-foreground" role="status">
						{strings.noResults(query.trim())}
					</p>
				{:else}
					<ul id="public-search-results" role="listbox" aria-label={strings.resultsLabel}>
						{#each results as result, index (result.path + '#' + result.anchor + ':' + index)}
							<!-- svelte-ignore a11y_click_events_have_key_events -->
							<li
								id={`public-search-option-${index}`}
								role="option"
								aria-selected={activeIndex === index}
								class="cursor-pointer rounded-lg px-3 py-2.5 transition-colors {activeIndex === index
									? 'bg-muted'
									: 'hover:bg-muted/60'}"
								onmouseenter={() => (activeIndex = index)}
								onclick={() => selectResult(result, index)}
							>
								<div class="flex items-start justify-between gap-3">
									<p class="min-w-0 truncate text-sm font-medium text-foreground">
										<HighlightedText text={result.title} terms={highlightTerms} />
									</p>
									{#if result.anchor}
										<span
											class="shrink-0 rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
										>
											#{result.anchor}
										</span>
									{/if}
								</div>
								{#if result.breadcrumb}
									<p class="mt-0.5 truncate text-[11px] text-muted-foreground" aria-label={strings.breadcrumbLabel}>
										{result.breadcrumb}
									</p>
								{/if}
								{#if result.snippet}
									<p class="mt-1 line-clamp-2 text-xs text-muted-foreground">
										<HighlightedText text={result.snippet} terms={highlightTerms} />
									</p>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
			</div>

			<footer
				class="flex items-center justify-end gap-3 border-t border-border px-3 py-2 text-[11px] text-muted-foreground"
				aria-hidden="true"
			>
				<span class="flex items-center gap-1">
					<kbd class="rounded border border-border bg-muted px-1"><ArrowUp class="size-3" /></kbd>
					<kbd class="rounded border border-border bg-muted px-1"><ArrowDown class="size-3" /></kbd>
				</span>
				<span class="flex items-center gap-1">
					<kbd class="rounded border border-border bg-muted px-1"><CornerDownLeft class="size-3" /></kbd>
				</span>
				<span class="rounded border border-border bg-muted px-1">esc</span>
			</footer>
		</div>
	</div>
{/if}
