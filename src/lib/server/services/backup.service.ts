import type { KanbanTask } from '../../domain/kanban/kanban.types.js';
import type { PageVersion } from '../../domain/page/page.types.js';
import type { WorkspaceSettings } from '../../domain/settings/settings.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import {
	listBoardRows,
	listTasksByWorkspace,
	type KanbanBoardRow
} from '../repositories/kanban.repo.js';
import { findAllNotes, type NoteRow } from '../repositories/note.repo.js';
import { findAllPages, type PageRow } from '../repositories/page.repo.js';
import { readWorkspaceSettings } from '../repositories/settings.repo.js';
import { listAllVersions } from '../repositories/version.repo.js';

export interface WorkspaceBackupPayload {
	exportedAt: string;
	formatVersion: 3;
	workspaceSlug: string;
	settings: WorkspaceSettings;
	pages: PageRow[];
	versions: PageVersion[];
	notes: NoteRow[];
	kanbanBoards: KanbanBoardRow[];
	kanbanTasks: KanbanTask[];
}

export async function createWorkspaceBackup(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<WorkspaceBackupPayload> {
	const [settings, pages, versions, notes, kanbanBoards, kanbanTasks] = await Promise.all([
		readWorkspaceSettings(workspaceId),
		findAllPages(workspaceId),
		listAllVersions(workspaceId),
		findAllNotes(workspaceId),
		listBoardRows(workspaceId),
		listTasksByWorkspace(workspaceId)
	]);

	return {
		exportedAt: new Date().toISOString(),
		formatVersion: 3,
		workspaceSlug: workspaceId,
		settings,
		pages,
		versions,
		notes,
		kanbanBoards,
		kanbanTasks
	};
}
