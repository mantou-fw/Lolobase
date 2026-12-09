export const TASK_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const KANBAN_COLUMN_COLORS = ['slate', 'sky', 'amber', 'emerald', 'violet', 'rose'] as const;
export type KanbanColumnColor = (typeof KANBAN_COLUMN_COLORS)[number];

export interface KanbanColumn {
	id: string;
	title: string;
	color: KanbanColumnColor;
	wipLimit: number;
	position: number;
}

export interface TaskChecklistItem {
	id: string;
	text: string;
	done: boolean;
}

export interface KanbanBoardSummary {
	id: string;
	workspaceId: string;
	title: string;
	description: string;
	icon: string;
	columns: KanbanColumn[];
	isDefault: boolean;
	taskCount: number;
	doneCount: number;
	overdueCount: number;
	createdBy: string;
	createdAt: string;
	updatedAt: string;
}

export interface KanbanTask {
	id: string;
	workspaceId: string;
	boardId: string;
	columnId: string;
	position: number;
	title: string;
	description: string;
	priority: TaskPriority;
	dueDate: string;
	tags: string[];
	assigneeId: string;
	assigneeName: string;
	checklist: TaskChecklistItem[];
	linkedPagePath: string;
	linkedNoteId: string;
	createdBy: string;
	createdAt: string;
	updatedAt: string;
}

export interface KanbanBoardWithTasks {
	board: KanbanBoardSummary;
	tasks: KanbanTask[];
}

export interface KanbanMemberOption {
	id: string;
	name: string;
	email: string;
	avatarColor: string;
}

export type TaskDueStatus = 'none' | 'overdue' | 'due-soon' | 'upcoming';
