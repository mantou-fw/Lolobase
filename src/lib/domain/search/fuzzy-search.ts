export type SearchMatchType = 'exact' | 'bm25' | 'fuzzy' | 'all';

export interface SearchableDocument {
	title: string;
	path: string;
	description: string;
	tags: string[];
	content: string;
}

export interface SearchToken {
	value: string;
	kind: 'word' | 'cjk';
}

export interface HybridSearchScore {
	score: number;
	matchType: SearchMatchType;
	matchedTerms: string[];
}

export interface HighlightSegment {
	text: string;
	highlighted: boolean;
}

const CJK_RUN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g;
const WORD_SPLIT_RE = /[\s/_.,:;!?()[\]{}<>"'`~|+=*\\-]+/;

export function tokenizeSearchQuery(query: string): SearchToken[] {
	const normalized = query.trim().toLowerCase();
	if (!normalized) return [];

	const tokens: SearchToken[] = [];
	const seen = new Set<string>();

	const pushToken = (value: string, kind: SearchToken['kind']) => {
		if (!value || seen.has(`${kind}:${value}`)) return;
		seen.add(`${kind}:${value}`);
		tokens.push({ value, kind });
	};

	const parts = normalized.split(WORD_SPLIT_RE).filter(Boolean);
	for (const part of parts) {
		const cjkRuns = part.match(CJK_RUN_RE);
		if (cjkRuns) {
			for (const run of cjkRuns) {
				pushToken(run, 'cjk');
				if (run.length >= 2) {
					for (let i = 0; i < run.length - 1; i += 1) {
						pushToken(run.slice(i, i + 2), 'cjk');
					}
				}
			}
			const nonCjk = part.replace(CJK_RUN_RE, ' ').trim();
			for (const word of nonCjk.split(/\s+/).filter(Boolean)) {
				pushToken(word, 'word');
			}
		} else {
			pushToken(part, 'word');
		}
	}

	return tokens;
}

/**
 * CJK bigrams for `doc_chunks.content_bigrams` matching, derived from the same
 * tokenizer used for queries. Mirrors `lolobase_cjk_bigrams()` in
 * drizzle/0017_phase1_search_index.sql (both follow CJK_RUN_RE above).
 */
export function extractCjkBigrams(text: string): string[] {
	const bigrams = new Set<string>();
	for (const token of tokenizeSearchQuery(text)) {
		if (token.kind === 'cjk' && token.value.length === 2) bigrams.add(token.value);
	}
	return [...bigrams].sort();
}

export function maxEditDistanceForToken(token: string): number {
	if (token.length <= 3) return 0;
	if (token.length <= 6) return 1;
	return 2;
}

/**
 * Bounded Optimal String Alignment (Damerau-Levenshtein) distance.
 * Returns maxDist + 1 when distance exceeds maxDist.
 */
export function damerauLevenshtein(a: string, b: string, maxDist: number): number {
	if (a === b) return 0;
	const m = a.length;
	const n = b.length;
	if (Math.abs(m - n) > maxDist) return maxDist + 1;
	if (m === 0) return n <= maxDist ? n : maxDist + 1;
	if (n === 0) return m <= maxDist ? m : maxDist + 1;

	let prevPrev = new Array<number>(n + 1).fill(0);
	let prev = new Array<number>(n + 1);
	let curr = new Array<number>(n + 1);

	for (let j = 0; j <= n; j += 1) prev[j] = j;

	for (let i = 1; i <= m; i += 1) {
		curr[0] = i;
		let rowMin = i;

		for (let j = 1; j <= n; j += 1) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			let val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);

			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
				val = Math.min(val, prevPrev[j - 2] + 1);
			}

			curr[j] = val;
			if (val < rowMin) rowMin = val;
		}

		if (rowMin > maxDist) return maxDist + 1;

		const tmp = prevPrev;
		prevPrev = prev;
		prev = curr;
		curr = tmp;
	}

	return prev[n];
}

/**
 * Obsidian / VS Code Quick Switcher style subsequence score against title/path.
 * Rewards word-boundary initials (e.g. "kg" -> "Knowledge Graph") and consecutive runs.
 */
export function scoreSubsequence(query: string, target: string): number {
	const q = query.replace(/\s+/g, '').toLowerCase();
	const t = target.toLowerCase();
	if (q.length < 2 || q.length > t.length) return 0;

	let qi = 0;
	let consecutive = 0;
	let boundaryHits = 0;
	let score = 0;

	for (let ti = 0; ti < t.length && qi < q.length; ti += 1) {
		if (t[ti] === q[qi]) {
			const isBoundary =
				ti === 0 || /[\s/_\-.]/.test(t[ti - 1]);
			if (isBoundary) {
				boundaryHits += 1;
				score += 5;
			} else {
				score += 1.5;
			}
			consecutive += 1;
			if (consecutive > 1) {
				score += Math.min(consecutive, 4) * 1.2;
			}
			qi += 1;
		} else {
			consecutive = 0;
		}
	}

	if (qi !== q.length) return 0;

	// Require either a boundary match or compact span to prevent random scattered noise
	const compactness = q.length / Math.max(t.length, 1);
	if (boundaryHits === 0 && compactness < 0.35) return 0;

	return Math.round((score + compactness * 6) * 10) / 10;
}

function extractUniqueWords(text: string, maxWords = 250): string[] {
	const words = text.toLowerCase().split(WORD_SPLIT_RE);
	const unique: string[] = [];
	const seen = new Set<string>();

	for (const word of words) {
		if (word.length < 3 || seen.has(word)) continue;
		seen.add(word);
		unique.push(word);
		if (unique.length >= maxWords) break;
	}

	return unique;
}

function findBestFuzzyWordMatch(
	token: string,
	words: string[],
	maxDist: number
): { word: string; dist: number } | null {
	if (maxDist <= 0) return null;

	let best: { word: string; dist: number } | null = null;
	for (const word of words) {
		const dist = damerauLevenshtein(token, word, maxDist);
		if (dist <= maxDist && (!best || dist < best.dist)) {
			best = { word, dist };
			if (dist === 1) break;
		}
	}
	return best;
}

function addMatchedTerm(set: Set<string>, term: string): void {
	const trimmed = term.trim();
	if (trimmed.length >= 2 && set.size < 10) {
		set.add(trimmed);
	}
}

export function scoreHybridSearchDocument(
	doc: SearchableDocument,
	query: string,
	bm25Score = 0
): HybridSearchScore {
	const trimmedQuery = query.trim().toLowerCase();
	if (!trimmedQuery) {
		return { score: 1, matchType: 'all', matchedTerms: [] };
	}

	const tokens = tokenizeSearchQuery(trimmedQuery);
	if (tokens.length === 0) {
		return { score: 1, matchType: 'all', matchedTerms: [] };
	}

	const title = doc.title.toLowerCase();
	const path = doc.path.toLowerCase();
	const description = doc.description.toLowerCase();
	const tags = doc.tags.map((tag) => tag.toLowerCase());
	const content = doc.content.toLowerCase();

	const titleWords = extractUniqueWords(title, 40);
	const pathWords = extractUniqueWords(path, 30);
	const descWords = extractUniqueWords(description, 60);
	const contentWords = extractUniqueWords(content, 240);

	let exactHits = 0;
	let fuzzyHits = 0;
	let tokenTotal = 0;
	const matchedTerms = new Set<string>();

	for (const token of tokens) {
		let score = 0;
		let tokenExact = false;

		if (title === token.value) {
			score += 28;
			tokenExact = true;
		} else if (title.includes(token.value)) {
			score += token.kind === 'cjk' ? 16 : 15;
			tokenExact = true;
		}

		if (path.includes(token.value)) {
			score += 11;
			tokenExact = true;
		}

		if (tags.some((tag) => tag === token.value)) {
			score += 12;
			tokenExact = true;
		} else if (tags.some((tag) => tag.includes(token.value))) {
			score += 9;
			tokenExact = true;
		}

		if (description.includes(token.value)) {
			score += 7;
			tokenExact = true;
		}

		if (content.includes(token.value)) {
			score += token.kind === 'cjk' ? 5 : 4;
			tokenExact = true;
		}

		if (tokenExact) {
			exactHits += 1;
			addMatchedTerm(matchedTerms, token.value);
			tokenTotal += score;
			continue;
		}

		// Fuzzy typo fallback (Damerau-Levenshtein) for Latin/alphanumeric words
		if (token.kind === 'word') {
			const maxDist = maxEditDistanceForToken(token.value);
			if (maxDist > 0) {
				const titleFuzzy = findBestFuzzyWordMatch(token.value, titleWords, maxDist);
				if (titleFuzzy) {
					score += titleFuzzy.dist === 1 ? 10 : 6;
					addMatchedTerm(matchedTerms, titleFuzzy.word);
				}

				const pathFuzzy = findBestFuzzyWordMatch(token.value, pathWords, maxDist);
				if (pathFuzzy) {
					score += pathFuzzy.dist === 1 ? 8 : 5;
					addMatchedTerm(matchedTerms, pathFuzzy.word);
				}

				const tagFuzzy = findBestFuzzyWordMatch(token.value, tags, maxDist);
				if (tagFuzzy) {
					score += tagFuzzy.dist === 1 ? 7 : 4;
					addMatchedTerm(matchedTerms, tagFuzzy.word);
				}

				const descFuzzy = findBestFuzzyWordMatch(token.value, descWords, maxDist);
				if (descFuzzy) {
					score += descFuzzy.dist === 1 ? 5 : 3;
					addMatchedTerm(matchedTerms, descFuzzy.word);
				}

				if (score === 0) {
					const contentFuzzy = findBestFuzzyWordMatch(token.value, contentWords, maxDist);
					if (contentFuzzy) {
						score += contentFuzzy.dist === 1 ? 3.5 : 2;
						addMatchedTerm(matchedTerms, contentFuzzy.word);
					}
				}
			}
		}

		if (score > 0) {
			fuzzyHits += 1;
			tokenTotal += score;
		}
	}

	// Subsequence / acronym match on title & path (e.g. "kg" -> "Knowledge Graph")
	let subsequenceScore = 0;
	if (!CJK_RUN_RE.test(trimmedQuery) && trimmedQuery.length <= 24) {
		const titleSub = scoreSubsequence(trimmedQuery, title);
		const pathSub = scoreSubsequence(trimmedQuery, path);
		subsequenceScore = Math.max(titleSub * 0.75, pathSub * 0.6);
		if (subsequenceScore >= 6 && matchedTerms.size === 0) {
			addMatchedTerm(matchedTerms, doc.title);
		}
	}
	CJK_RUN_RE.lastIndex = 0;

	// Exact full phrase boost
	let phraseBonus = 0;
	if (tokens.length > 1) {
		if (title.includes(trimmedQuery)) phraseBonus += 16;
		else if (description.includes(trimmedQuery)) phraseBonus += 8;
		else if (content.includes(trimmedQuery)) phraseBonus += 5;
	}

	const matchedCount = exactHits + fuzzyHits;
	const coverageRatio = matchedCount / tokens.length;

	// Combine PostgreSQL full-text BM25 score cleanly
	const normalizedBm25 = bm25Score > 0 ? Math.min(bm25Score * 12, 35) : 0;

	if (matchedCount === 0 && subsequenceScore < 6 && normalizedBm25 <= 0) {
		return { score: 0, matchType: 'fuzzy', matchedTerms: [] };
	}

	// For multi-word queries without BM25 or subsequence match, require at least 50% token coverage
	if (tokens.length >= 2 && coverageRatio < 0.5 && subsequenceScore < 6 && normalizedBm25 <= 0) {
		return { score: 0, matchType: 'fuzzy', matchedTerms: [] };
	}

	let total = tokenTotal + phraseBonus + normalizedBm25 + (matchedCount === 0 ? subsequenceScore : subsequenceScore * 0.25);

	// Full coverage bonus rewards documents matching every query term
	if (matchedCount === tokens.length) {
		total *= 1.35;
	} else if (matchedCount > 0) {
		total *= 0.65 + 0.35 * coverageRatio;
	}

	let matchType: SearchMatchType = 'fuzzy';
	if (exactHits === tokens.length) {
		matchType = 'exact';
	} else if (normalizedBm25 > 0 && exactHits > 0) {
		matchType = 'bm25';
	} else if (normalizedBm25 > 0 && fuzzyHits === 0) {
		matchType = 'bm25';
	}

	return {
		score: Math.round(total * 100) / 100,
		matchType,
		matchedTerms: [...matchedTerms]
	};
}

export function extractContextSnippet(
	content: string,
	description: string,
	matchedTerms: string[]
): string {
	const cleaned = content
		.replace(/```[\s\S]*?```/g, ' ')
		.replace(/[#>*_`[\]()]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();

	if (!cleaned) return description;

	const lower = cleaned.toLowerCase();
	const firstMatchIndex = matchedTerms
		.map((term) => lower.indexOf(term.toLowerCase()))
		.filter((index) => index >= 0)
		.sort((a, b) => a - b)[0];

	if (firstMatchIndex === undefined) {
		return cleaned.slice(0, 180) + (cleaned.length > 180 ? '...' : '');
	}

	const start = Math.max(0, firstMatchIndex - 60);
	const end = Math.min(cleaned.length, firstMatchIndex + 140);
	const prefix = start > 0 ? '...' : '';
	const suffix = end < cleaned.length ? '...' : '';
	return `${prefix}${cleaned.slice(start, end).trim()}${suffix}`;
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function buildHighlightSegments(text: string, terms: string[]): HighlightSegment[] {
	if (!text) return [];
	const usable = [...new Set(terms.map((t) => t.trim()).filter((t) => t.length >= 2))].sort(
		(a, b) => b.length - a.length
	);
	if (usable.length === 0) {
		return [{ text, highlighted: false }];
	}

	const pattern = new RegExp(`(${usable.map(escapeRegExp).join('|')})`, 'gi');
	const parts = text.split(pattern);
	const lowerSet = new Set(usable.map((t) => t.toLowerCase()));

	return parts
		.filter((part) => part.length > 0)
		.map((part) => ({
			text: part,
			highlighted: lowerSet.has(part.toLowerCase())
		}));
}
