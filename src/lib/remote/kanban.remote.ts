import { command, query } from '$app/server';
import { z } from 'zod';
import {
	createBoardSchema,
	createTaskSchema,
	deleteBoardSchema,
	deleteTaskSchema,
	moveTaskSchema,
	updateBoardSchema,
	updateTaskSchema
} from '#lib/domain/kanban/kanban.schema.js';
import type { KanbanMemberOption } from '#lib/domain/kanban/kanban.types.js';
import { listPublicUsers } from '#lib/server/repositories/user.repo.js';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import {
	createBoard,
	createTask,
	deleteBoard,
	deleteTask,
	getBoardWithTasks,
	listWorkspaceBoards,
	moveTask,
	updateBoard,
	updateTask
} from '#lib/server/services/kanban.service.js';

export const fetchKanbanBoards = query(async () => {
	await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return listWorkspaceBoards(workspace);
});

export const fetchKanbanBoardById = query(z.string().min(1), async (boardId) => {
	await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return getBoardWithTasks(boardId, workspace);
});

export const fetchKanbanAssignees = query(async (): Promise<KanbanMemberOption[]> => {
	await assertPermission('pages:read');
	const users = await listPublicUsers();
	return users.map((u) => ({
		id: u.id,
		name: u.name,
		email: u.email,
		avatarColor: u.avatarColor
	}));
});

export const createKanbanBoardCommand = command(createBoardSchema, async (input) => {
	const actor = await assertPermission('tasks:write');
	const workspace = await resolveActiveWorkspaceSlug();
	const created = await createBoard(input, actor.name, workspace);
	await fetchKanbanBoards().refresh();
	return created;
});

export const updateKanbanBoardCommand = command(updateBoardSchema, async (input) => {
	await assertPermission('tasks:write');
	const workspace = await resolveActiveWorkspaceSlug();
	const updated = await updateBoard(input, workspace);
	await Promise.all([fetchKanbanBoards().refresh(), fetchKanbanBoardById(updated.id).refresh()]);
	return updated;
});

export const deleteKanbanBoardCommand = command(deleteBoardSchema, async ({ id }) => {
	await assertPermission('tasks:write');
	const workspace = await resolveActiveWorkspaceSlug();
	const result = await deleteBoard(id, workspace);
	await fetchKanbanBoards().refresh();
	return result;
});

export const createKanbanTaskCommand = command(createTaskSchema, async (input) => {
	const actor = await assertPermission('tasks:write');
	const workspace = await resolveActiveWorkspaceSlug();
	const created = await createTask(input, actor.name, workspace);
	await Promise.all([
		fetchKanbanBoards().refresh(),
		fetchKanbanBoardById(created.boardId).refresh()
	]);
	return created;
});

export const updateKanbanTaskCommand = command(updateTaskSchema, async (input) => {
	await assertPermission('tasks:write');
	const workspace = await resolveActiveWorkspaceSlug();
	const updated = await updateTask(input, workspace);
	await Promise.all([
		fetchKanbanBoards().refresh(),
		fetchKanbanBoardById(updated.boardId).refresh()
	]);
	return updated;
});

export const moveKanbanTaskCommand = command(moveTaskSchema, async (input) => {
	await assertPermission('tasks:write');
	const workspace = await resolveActiveWorkspaceSlug();
	const updated = await moveTask(input, workspace);
	await Promise.all([
		fetchKanbanBoards().refresh(),
		fetchKanbanBoardById(updated.board.id).refresh()
	]);
	return updated;
});

export const deleteKanbanTaskCommand = command(deleteTaskSchema, async ({ id }) => {
	await assertPermission('tasks:write');
	const workspace = await resolveActiveWorkspaceSlug();
	const result = await deleteTask(id, workspace);
	await Promise.all([
		fetchKanbanBoards().refresh(),
		fetchKanbanBoardById(result.boardId).refresh()
	]);
	return result;
});
