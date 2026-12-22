import { describe, expect, it } from 'vitest';
import {
	buildDailyNoteTemplate,
	buildNoteExcerpt,
	formatDailyDate,
	parseMarkdownChecklists,
	toggleChecklistItemAtLine
} from './note-checklist.js';
import { createNoteSchema, openDailyNoteSchema } from './note.schema.js';

describe('note domain checklists and schemas', () => {
	it('parses markdown checklists while ignoring fenced code blocks', () => {
		const markdown = [
			'# Sprint Scratchpad',
			'- [ ] Draft API contract',
			'- [x] Set up PostgreSQL schema',
			'```md',
			'- [ ] Ignore this code sample',
			'```',
			'* [X] Add unit tests'
		].join('\n');

		const summary = parseMarkdownChecklists(markdown);
		expect(summary.total).toBe(3);
		expect(summary.completed).toBe(2);
		expect(summary.items.map((item) => ({ line: item.lineIndex, checked: item.checked }))).toEqual([
			{ line: 1, checked: false },
			{ line: 2, checked: true },
			{ line: 6, checked: true }
		]);
	});

	it('toggles a specific checklist line cleanly without altering other lines', () => {
		const source = '- [ ] First\n- [x] Second\nRegular text';
		const toggledFirst = toggleChecklistItemAtLine(source, 0);
		expect(toggledFirst).toBe('- [x] First\n- [x] Second\nRegular text');

		const toggledSecond = toggleChecklistItemAtLine(toggledFirst, 1);
		expect(toggledSecond).toBe('- [x] First\n- [ ] Second\nRegular text');

		// Non-checklist line stays untouched
		expect(toggleChecklistItemAtLine(toggledSecond, 2)).toBe(toggledSecond);
	});

	it('builds clean plain-text excerpts and daily templates', () => {
		const excerpt = buildNoteExcerpt('## Heading\n- [ ] Check **important** `code` item');
		expect(excerpt).toContain('Heading');
		expect(excerpt).toContain('Check important code item');

		const dateStr = formatDailyDate(new Date(2026, 11, 9));
		expect(dateStr).toBe('2026-12-09');
		expect(buildDailyNoteTemplate(dateStr)).toContain('Focus for 2026-12-09');
	});

	it('normalizes tags and validates daily note dates', () => {
		const parsed = createNoteSchema.parse({
			title: ' Quick Note ',
			tags: ['Ideas', 'ideas', 'Work'],
			linkedPagePath: 'Guides/Getting Started'
		});
		expect(parsed.title).toBe('Quick Note');
		expect(parsed.tags).toEqual(['ideas', 'work']);
		expect(parsed.linkedPagePath).toBe('guides/getting-started');

		expect(openDailyNoteSchema.safeParse({ date: '2026-12-09' }).success).toBe(true);
		expect(openDailyNoteSchema.safeParse({ date: '12/09/2026' }).success).toBe(false);
	});
});
