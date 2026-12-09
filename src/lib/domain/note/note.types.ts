export const NOTE_COLORS = ['default', 'amber', 'emerald', 'sky', 'violet', 'rose'] as const;

export type NoteColor = (typeof NOTE_COLORS)[number];

export interface NoteChecklistItem {
	lineIndex: number;
	text: string;
	checked: boolean;
}

export interface NoteChecklistSummary {
	total: number;
	completed: number;
	items: NoteChecklistItem[];
}

export interface NoteSummary {
	id: string;
	workspaceId: string;
	title: string;
	excerpt: string;
	tags: string[];
	color: NoteColor;
	isPinned: boolean;
	isArchived: boolean;
	isDaily: boolean;
	dailyDate: string;
	linkedPagePath: string;
	checklistTotal: number;
	checklistCompleted: number;
	authorId: string;
	authorName: string;
	createdAt: string;
	updatedAt: string;
}

export interface NoteDetail extends NoteSummary {
	content: string;
	renderedHtml: string;
	checklist: NoteChecklistSummary;
}

export interface NoteListFilter {
	view?: 'active' | 'pinned' | 'daily' | 'archived' | 'all';
	tag?: string;
	query?: string;
}
