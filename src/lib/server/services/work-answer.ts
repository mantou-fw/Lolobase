import { extractContextSnippet, scoreHybridSearchDocument } from '../../domain/search/fuzzy-search.js';
import { orderTasks, shiftDate, type WorkAnswer, type WorkSource, type WorkTask } from '../../domain/work/work.js';

export interface WorkDocument {
	source: WorkSource | WorkTask;
	body: string;
	description?: string;
	tags: string[];
	pinned?: boolean;
	links: string[];
}

const questionWords = new Set([
	'what whats whos wheres where when which why how many show find tell list summarize about',
	'does do did can please could should need needs we our me i my mine to is are the a an and',
	'for in from on of at with any all has have been who own owns owner assigned assignee responsible',
	'unassigned urgent overdue late due deadline deadlines today tomorrow changed changes updated',
	'recent recently latest open done completed closed task tasks priorities focus attention pending',
	'review reviews proposal proposals approval approvals comment comments discussion discussions',
	'note notes page pages'
].join(' ').split(' '));

// Only interpret questions we can answer with stored fields. Other questions
// retrieve passages, with the original title and a link for verification.
export function parseQuestion(question: string, mine: boolean) {
	const q = question.toLowerCase().replace(/[’']/g, '');
	const assigned = mine || /\b(my|mine|assigned to me|i (?:need to do|work on|focus on))\b/.test(q);
	const overdue = /\b(overdue|past due|late)\b/.test(q);
	const owner = /\b(who|whos|owns?|owner|assignee|responsible)\b/.test(q);
	const due = /\b(due|deadline|deadlines)\b/.test(q);
	const changed = /\b(changed|changes|updated|recent|recently|latest)\b/.test(q);
	const completed = /\b(done|completed|closed)\b/.test(q);
	const urgent = /\burgent\b/.test(q);
	const unassigned = /\bunassigned\b/.test(q);
	const focus = /\b(priorities|focus|attention|work on|need to do|on my plate)\b/.test(q);
	const task = /\bassigned\b/.test(q) || focus || assigned || overdue || owner || due || urgent || completed || unassigned ||
		/\b(tasks?|action items?)\b/.test(q);
	const kind = task ? 'task'
		: /\b(reviews?|approvals?|proposals?)\b/.test(q) ? 'review'
		: /\b(comments?|discussions?)\b/.test(q) ? 'comment'
		: /\bnotes?\b/.test(q) ? 'note' : /\bpages?\b/.test(q) ? 'page' : undefined;
	const today = /\btoday\b/.test(q) && (!focus || due) && !overdue;
	const tomorrow = /\btomorrow\b/.test(q);
	const week = /\b(this week|next (?:seven|7) days)\b/.test(q);
	const query = q
		.replace(/\b(past due|this week|next (?:seven|7) days|action items?|work on|on my plate)\b/g, ' ')
		.split(/[\s?#,!.:]+/)
		.filter((word) => word && !questionWords.has(word))
		.join(' ');
	return { kind, assigned, overdue, owner, due, changed, completed, urgent, unassigned, today, tomorrow, week, query };
}

// Quote the most relevant passage instead of guessing an answer from a title.
function bestPassage(doc: WorkDocument, terms: string[]) {
	const candidates = [doc.description ?? '', ...doc.body.replace(/```[\s\S]*?```/g, ' ').split(/\n+|(?<=[.!?。！？])\s+/)];
	let best = '';
	let bestScore = -1;
	for (const line of candidates) {
		if (!line.trim() || /^\s*#/.test(line)) continue;
		const lower = line.toLowerCase();
		const score = terms.reduce((n, term) => n + Number(lower.includes(term.toLowerCase())), 0);
		if (score > bestScore) { best = line; bestScore = score; }
	}
	return extractContextSnippet(best || doc.body, doc.source.detail, terms);
}

function evidenceText(doc: WorkDocument, terms: string[]) {
	const { source, body } = doc;
	if (source.kind === 'task' && 'assignee' in source) {
		return [source.detail, source.assignee, source.priority + ' priority',
			source.dueDate ? 'Due ' + source.dueDate : 'No due date',
			body && extractContextSnippet(body, '', terms)].filter(Boolean).join(' · ');
	}
	if (source.kind === 'review' || source.kind === 'comment') return source.detail;
	return bestPassage(doc, terms);
}

export function answerFromSources(
	docs: WorkDocument[],
	{ question, date, mine, timeZone }: { question: string; date: string; mine: boolean; timeZone?: string },
	filter = parseQuestion(question, mine)
): WorkAnswer {
	const localDay = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
	const tomorrow = shiftDate(date, 1);
	const weekEnd = shiftDate(date, /\bthis week\b/i.test(question)
		? (7 - new Date(date + 'T00:00:00Z').getUTCDay()) % 7 : 6);
	const weekStart = /\bthis week\b/i.test(question) ? shiftDate(weekEnd, -6) : shiftDate(date, -6);
	const taskOrder = orderTasks(date);
	const matches = docs.flatMap((doc) => {
		const s = doc.source;
		if (filter.kind && s.kind !== filter.kind) return [];
		if (!filter.kind && !filter.changed && !filter.query) return [];
		const task = 'assignee' in s ? s : null;
		if (filter.kind === 'task' && task) {
			if (filter.assigned && !task.mine) return [];
			if (filter.unassigned && task.assignee !== 'Unassigned') return [];
			if (filter.urgent && task.priority !== 'urgent') return [];
			if (filter.completed ? !task.done : !filter.changed && task.done) return [];
			if (filter.overdue && (!task.dueDate || task.dueDate >= date || task.done)) return [];
			if (filter.due && !task.dueDate) return [];
			if (filter.today && !filter.changed && task.dueDate !== date) return [];
			if (filter.tomorrow && task.dueDate !== tomorrow) return [];
			if (filter.week && !filter.changed && (task.dueDate < date || task.dueDate > weekEnd)) return [];
		}
		if (filter.changed) {
			const day = localDay.format(new Date(s.updatedAt));
			if (day < (filter.today ? date : weekStart) || day > date) return [];
		}
		const scored = scoreHybridSearchDocument({
			title: s.title, path: s.detail, description: task?.assignee ?? doc.description ?? '',
			content: doc.body, tags: doc.tags
		}, filter.query);
		if (!scored.score || (filter.query && scored.matchType === 'all')) return [];
		return [{ doc, score: scored.score, terms: scored.matchedTerms }];
	});
	matches.sort((a, b) => {
		const left = a.doc.source;
		const right = b.doc.source;
		// The first citation for an activity question must be the latest match.
		if (filter.changed && left.updatedAt !== right.updatedAt) return right.updatedAt.localeCompare(left.updatedAt);
		const rank = b.score - a.score;
		if (rank) return rank;
		if (filter.kind === 'task' && !filter.changed && 'assignee' in left && 'assignee' in right) return taskOrder(left, right);
		return right.updatedAt.localeCompare(left.updatedAt);
	});

	const related = new Map<string, WorkSource[]>();
	const sources = new Map(docs.map(({ source }) => [source.id, source]));
	for (const { source, links } of docs) {
		for (const id of links) {
			const target = sources.get(id);
			if (!target || target.id === source.id) continue;
			for (const [a, b] of [[source, target], [target, source]]) {
				const bucket = related.get(a.id) ?? [];
				if (bucket.length < 4 && !bucket.some((s) => s.id === b.id)) bucket.push(b);
				related.set(a.id, bucket);
			}
		}
	}
	const evidence = matches.slice(0, 10).map(({ doc, terms }) => ({
		source: doc.source,
		excerpt: evidenceText(doc, terms),
		related: related.get(doc.source.id) ?? []
	}));
	const count = matches.length;
	const first = evidence[0]?.source;
	let summary = 'No matching sources found. Try a project name, an assignee or a shorter question.';
	if (first) {
		if (filter.kind === 'task' && 'assignee' in first) {
			const label = filter.overdue ? 'overdue ' : '';
			const taskCount = `${count} ${label}task${count === 1 ? '' : 's'}${filter.today && !filter.changed ? ' due today' : ''}`;
			summary = filter.owner
				? `${first.title} — ${first.assignee} [1]`
				: `${taskCount} matched. ${first.title} · ${first.assignee}${first.dueDate ? ' · Due ' + first.dueDate : ''} [1]`;
		} else if (filter.changed) {
			summary = `${count} update${count === 1 ? '' : 's'} since ${filter.today ? date : weekStart}. Latest update to “${first.title}” [1]`;
		} else {
			summary = evidence.slice(0, 3).map(({ source, excerpt }, i) =>
				(source.kind === 'comment' || source.kind === 'review' ? source.title : excerpt) + ' [' + (i + 1) + ']'
			).join('\n');
		}
	}
	return { question, summary, matches: count, evidence };
}
