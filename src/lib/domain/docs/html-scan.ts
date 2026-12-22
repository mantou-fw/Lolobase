export interface ScannedHtmlAttribute {
	name: string;
	value: string;
}

export interface ScannedHtmlTag {
	name: string;
	raw: string;
	start: number;
	end: number;
	attributes: ScannedHtmlAttribute[];
}

const NAMED_ENTITIES: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: '\u00a0',
	colon: ':',
	sol: '/',
	percnt: '%',
	num: '#',
	quest: '?',
	equals: '=',
	copy: '\u00a9',
	reg: '\u00ae',
	hellip: '\u2026',
	mdash: '\u2014',
	ndash: '\u2013',
	lsquo: '\u2018',
	rsquo: '\u2019',
	ldquo: '\u201c',
	rdquo: '\u201d'
};

/** Decode common named and numeric HTML character references. */
export function decodeHtmlEntities(value: string): string {
	return value.replace(
		/&(?:#([0-9]+)|#x([0-9a-f]+)|([a-z][a-z0-9]+));?/gi,
		(full, decimal: string | undefined, hex: string | undefined, named: string | undefined) => {
			if (decimal) {
				const codePoint = Number.parseInt(decimal, 10);
				try {
					return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : full;
				} catch {
					return full;
				}
			}
			if (hex) {
				const codePoint = Number.parseInt(hex, 16);
				try {
					return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : full;
				} catch {
					return full;
				}
			}
			if (named) {
				const decoded = NAMED_ENTITIES[named.toLowerCase()];
				if (decoded !== undefined) return decoded;
			}
			return full;
		}
	);
}

function isHtmlSpace(char: string | undefined): boolean {
	return char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f';
}

function isTagNameStart(char: string | undefined): boolean {
	return Boolean(char && /[A-Za-z]/.test(char));
}

function isTagNameChar(char: string | undefined): boolean {
	return Boolean(char && /[A-Za-z0-9:-]/.test(char));
}

/**
 * Minimal HTML start-tag tokenizer that respects quoted attribute values and
 * comments. It intentionally only reports start tags; closing tags, comments,
 * declarations and processing instructions are skipped.
 */
export function scanHtmlStartTags(html: string): ScannedHtmlTag[] {
	const tags: ScannedHtmlTag[] = [];
	let cursor = 0;
	while (cursor < html.length) {
		const open = html.indexOf('<', cursor);
		if (open < 0) break;
		if (html.startsWith('<!--', open)) {
			const close = html.indexOf('-->', open + 4);
			cursor = close < 0 ? html.length : close + 3;
			continue;
		}
		if (html.startsWith('<![CDATA[', open)) {
			const close = html.indexOf(']]>', open + 9);
			cursor = close < 0 ? html.length : close + 3;
			continue;
		}
		if (html[open + 1] === '!' || html[open + 1] === '?') {
			const close = html.indexOf('>', open + 2);
			cursor = close < 0 ? html.length : close + 1;
			continue;
		}
		if (html[open + 1] === '/') {
			const close = html.indexOf('>', open + 2);
			cursor = close < 0 ? html.length : close + 1;
			continue;
		}
		if (!isTagNameStart(html[open + 1])) {
			cursor = open + 1;
			continue;
		}
		let scan = open + 1;
		while (scan < html.length && isTagNameChar(html[scan])) scan += 1;
		const name = html.slice(open + 1, scan).toLowerCase();
		const attributes: ScannedHtmlAttribute[] = [];
		let closed = false;
		while (scan < html.length) {
			while (scan < html.length && isHtmlSpace(html[scan])) scan += 1;
			if (scan >= html.length) break;
			if (html[scan] === '>') {
				scan += 1;
				closed = true;
				break;
			}
			if (html[scan] === '/') {
				scan += 1;
				continue;
			}
			const attrStart = scan;
			while (
				scan < html.length &&
				!isHtmlSpace(html[scan]) &&
				html[scan] !== '=' &&
				html[scan] !== '>' &&
				html[scan] !== '/'
			) {
				scan += 1;
			}
			const rawName = html.slice(attrStart, scan);
			if (!rawName) {
				scan += 1;
				continue;
			}
			while (scan < html.length && isHtmlSpace(html[scan])) scan += 1;
			let rawValue = '';
			if (html[scan] === '=') {
				scan += 1;
				while (scan < html.length && isHtmlSpace(html[scan])) scan += 1;
				const quote = html[scan];
				if (quote === '"' || quote === "'") {
					scan += 1;
					const valueStart = scan;
					while (scan < html.length && html[scan] !== quote) scan += 1;
					rawValue = html.slice(valueStart, scan);
					if (scan < html.length) scan += 1;
				} else {
					const valueStart = scan;
					while (
						scan < html.length &&
						!isHtmlSpace(html[scan]) &&
						html[scan] !== '>'
					) {
						scan += 1;
					}
					rawValue = html.slice(valueStart, scan);
				}
			}
			attributes.push({
				name: rawName.toLowerCase(),
				value: decodeHtmlEntities(rawValue)
			});
		}
		if (!closed) break;
		tags.push({
			name,
			raw: html.slice(open, scan),
			start: open,
			end: scan,
			attributes
		});
		cursor = scan;
	}
	return tags;
}

/** Return the first decoded value for an exact (case-insensitive) attribute name. */
export function getHtmlAttribute(tag: ScannedHtmlTag, name: string): string | null {
	const target = name.toLowerCase();
	for (const attribute of tag.attributes) {
		if (attribute.name === target) return attribute.value;
	}
	return null;
}

/** Mask HTML comments while keeping line breaks and length unchanged. */
export function maskHtmlCommentsInChars(source: string, chars: string[]): void {
	const commentRe = /<!--[\s\S]*?(?:-->|$)/g;
	for (const match of source.matchAll(commentRe)) {
		const start = match.index ?? 0;
		const end = start + match[0].length;
		for (let index = start; index < end; index += 1) {
			if (chars[index] !== '\n') chars[index] = ' ';
		}
	}
}
