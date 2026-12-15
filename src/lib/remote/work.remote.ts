import { command, query } from '$app/server';
import { z } from 'zod';
import { askSchema, briefSchema, questionSchema } from '#lib/domain/work/work.js';
import { savedQuestions, setSavedQuestion } from '#lib/server/repositories/work.repo.js';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import { askWorkspace, getWorkBrief } from '#lib/server/services/work.service.js';

async function context() {
	const user = await assertPermission('pages:read');
	return { user, role: user.rbacRole, workspaceId: await resolveActiveWorkspaceSlug() };
}

export const fetchWorkBrief = query(briefSchema, async (input) => getWorkBrief(await context(), input));

// Questions can contain sensitive names. Submit via POST and don't put them in URLs.
export const askWork = command(askSchema, async (input) => askWorkspace(await context(), input));

export const fetchSavedQuestions = query(async () => {
	const ctx = await context();
	return savedQuestions(ctx.workspaceId, ctx.user.id);
});

export const saveQuestion = command(
	z.object({ question: questionSchema, save: z.boolean() }),
	async ({ question, save }) => {
		const ctx = await context();
		await setSavedQuestion(ctx.workspaceId, ctx.user.id, question, save);
		await fetchSavedQuestions().refresh();
	}
);
