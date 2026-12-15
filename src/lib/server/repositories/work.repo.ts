import { createHash } from 'node:crypto';
import { getDb } from '../db/bootstrap.js';
import { runQuery } from '../db/client.js';
import { toRecordId } from '../db/record-id.js';

export async function savedQuestions(workspace: string, user: string): Promise<string[]> {
	const [rows] = await runQuery<[Array<{ question: string }>]>(
		await getDb(),
		`SELECT question, created_at FROM saved_question
		 WHERE workspace_id = $workspace AND user_id = $user ORDER BY created_at DESC;`,
		{ workspace, user }
	);
	return rows.map((r) => r.question);
}

// A deterministic key makes repeat saves idempotent. Never store the answers,
// since a role or the underlying records can change between visits.
export async function setSavedQuestion(workspace: string, user: string, question: string, save: boolean) {
	const key = createHash('sha256').update(JSON.stringify([workspace, user, question])).digest('hex');
	const id = toRecordId('saved_question', key);
	await runQuery(await getDb(), save
		? 'UPSERT $id SET workspace_id = $workspace, user_id = $user, question = $question, created_at = $now;'
		: 'DELETE $id WHERE workspace_id = $workspace AND user_id = $user;',
		{ id, workspace, user, question, now: new Date().toISOString() }
	);
}

export async function deleteSavedQuestions(workspace: string) {
	await runQuery(await getDb(), 'DELETE saved_question WHERE workspace_id = $workspace;', { workspace });
}
