import type { NoteChecklistItem, NoteChecklistSummary } from './note.types.js';

const CHECKLIST_LINE_RE = /^(\s*[-*+]\s+\[)([ xX])(\]\s+)(.*)$/;
const CODE_FENCE_RE = /^\s*(```|~~~)/;

export function parseMarkdownChecklists(markdown: string): NoteChecklistSummary {
	const lines = markdown.split(/\r?\n/);
	const items: NoteChecklistItem[] = [];
	let inFence = false;

	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i];
		if (CODE_FENCE_RE.test(line)) {
			inFence = !inFence;
			continue;
		}
		if (inFence) continue;

		const match = line.match(CHECKLIST_LINE_RE);
		if (!match) continue;
		const checked = match[2].toLowerCase() === 'x';
		const text = match[4].trim();
		if (!text) continue;

		items.push({
			lineIndex: i,
			text,
			checked
		});
	}

	const completed = items.filter((item) => item.checked).length;
	return {
		total: items.length,
		completed,
		items
	};
}

export function toggleChecklistItemAtLine(markdown: string, lineIndex: number): string {
	const lineBreak = markdown.includes('\r\n') ? '\r\n' : '\n';
	const lines = markdown.split(/\r?\n/);
	if (lineIndex < 0 || lineIndex >= lines.length) {
		return markdown;
	}

	const target = lines[lineIndex];
	const match = target.match(CHECKLIST_LINE_RE);
	if (!match) {
		return markdown;
	}

	const nextMark = match[2].toLowerCase() === 'x' ? ' ' : 'x';
	lines[lineIndex] = `${match[1]}${nextMark}${match[3]}${match[4]}`;
	return lines.join(lineBreak);
}

export function buildNoteExcerpt(content: string, maxLength = 140): string {
	const cleaned = content
		.replace(/```[\s\S]*?```/g, ' ')
		.replace(/^#{1,6}\s+/gm, '')
		.replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, '')
		.replace(/[*_`~>#]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();

	if (cleaned.length <= maxLength) return cleaned;
	return `${cleaned.slice(0, maxLength - 1).trimEnd()}…`;
}

export function formatDailyDate(date: Date = new Date()): string {
	const year = date.getFullYear();
	const month = String(date.getMonth() + 1).padStart(2, '0');
	const day = String(date.getDate()).padStart(2, '0');
	return `${year}-${month}-${day}`;
}

export function buildDailyNoteTitle(dateStr: string): string {
	return `Daily Note · ${dateStr}`;
}

export function buildDailyNoteTemplate(dateStr: string): string {
	return `## Focus for ${dateStr}

- [ ] Review priorities and open Kanban tasks
- [ ] Capture key decisions and links

## Notes

- 

## Follow-ups

- [ ] 
`;
}
