/**
 * Deterministic `Accept` negotiation for public docs (AMB-P1-4 / E4.4).
 *
 * Markdown is served ONLY when `text/markdown` is explicitly listed with
 * `q > 0` and its q-value is strictly higher than every media range that also
 * accepts `text/html` (or when nothing accepts `text/html` at all). Ties serve
 * HTML, and wildcards (star/star, text/star) never select Markdown by themselves.
 */

export interface AcceptMediaRange {
	type: string;
	subtype: string;
	/** Quality factor in [0, 1]; invalid q parameters resolve to 0. */
	q: number;
}

const MEDIA_RANGE_RE = /^[!#$%&'*+.^_`|~0-9a-z-]+\/[!#$%&'*+.^_`|~0-9a-z-]+$/;
const QVALUE_RE = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/;

function parseQValue(raw: string | undefined): number {
	if (raw === undefined) return 1;
	const value = raw.trim().replace(/^"(.*)"$/, '$1');
	if (!QVALUE_RE.test(value)) return 0;
	return Number(value);
}

/** Parse an Accept header into lowercase media ranges with normalized q-values. */
export function parseAcceptHeader(header: string | null | undefined): AcceptMediaRange[] {
	if (!header) return [];
	const ranges: AcceptMediaRange[] = [];
	for (const element of header.split(',')) {
		const segments = element.split(';');
		const mediaRange = (segments[0] ?? '').trim().toLowerCase();
		if (!mediaRange || !MEDIA_RANGE_RE.test(mediaRange)) continue;
		const [type, subtype] = mediaRange.split('/') as [string, string];
		let q = 1;
		for (const parameter of segments.slice(1)) {
			const separator = parameter.indexOf('=');
			if (separator < 0) continue;
			const name = parameter.slice(0, separator).trim().toLowerCase();
			if (name !== 'q') continue;
			q = parseQValue(parameter.slice(separator + 1));
			break;
		}
		ranges.push({ type, subtype, q });
	}
	return ranges;
}

function highestQ(
	ranges: readonly AcceptMediaRange[],
	matches: (range: AcceptMediaRange) => boolean
): number | null {
	let highest: number | null = null;
	for (const range of ranges) {
		if (!matches(range)) continue;
		if (highest === null || range.q > highest) highest = range.q;
	}
	return highest;
}

/**
 * True only when `text/markdown` is explicitly acceptable AND strictly
 * preferred over every range that accepts `text/html`.
 */
export function prefersMarkdownOverHtml(header: string | null | undefined): boolean {
	const ranges = parseAcceptHeader(header);
	if (ranges.length === 0) return false;
	const markdownQ = highestQ(
		ranges,
		(range) => range.type === 'text' && range.subtype === 'markdown'
	);
	if (markdownQ === null || markdownQ <= 0) return false;
	// `text/html` is accepted by its exact range or by `text/*` / wildcard ranges.
	const htmlQ = highestQ(
		ranges,
		(range) =>
			(range.type === 'text' && range.subtype === 'html') ||
			(range.type === 'text' && range.subtype === '*') ||
			(range.type === '*' && range.subtype === '*')
	);
	return htmlQ === null || markdownQ > htmlQ;
}
