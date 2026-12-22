import type { ReaderHandoffResult } from '../../domain/reader/reader.types.js';
import { resolveReaderProviderConfig } from '../config/reader-config.js';
import {
	insertReaderEscalation,
	listReaderEscalations,
	type ReaderEscalationEntry
} from '../repositories/reader.repo.js';
import {
	normalizeHandoffContact,
	normalizeHandoffPagePath,
	normalizeHandoffPageUrl,
	normalizeReaderQuestion,
	resolvePublicReaderWorkspace,
	type ResolvedReaderWorkspace
} from './reader.service.js';

export interface CreateReaderHandoffInput {
	workspaceSlug: string;
	question: unknown;
	pagePath?: unknown;
	pageUrl?: unknown;
	contact?: unknown;
	resolvedWorkspace?: ResolvedReaderWorkspace | null;
}

/**
 * Record a public Reader Assistant handoff/escalation. Invalid workspace
 * returns null (uniform 404); invalid input throws ReaderInputError.
 */
export async function createReaderHandoff(
	input: CreateReaderHandoffInput
): Promise<ReaderHandoffResult | null> {
	const config = resolveReaderProviderConfig(process.env);
	const workspace =
		input.resolvedWorkspace !== undefined
			? input.resolvedWorkspace
			: await resolvePublicReaderWorkspace(input.workspaceSlug);
	if (!workspace) return null;
	const question = normalizeReaderQuestion(input.question, config.maxQuestionChars);
	const pagePath = normalizeHandoffPagePath(input.pagePath);
	const pageUrl = normalizeHandoffPageUrl(input.pageUrl, workspace.slug);
	const contact = normalizeHandoffContact(input.contact);
	const created = await insertReaderEscalation({
		workspaceId: workspace.slug,
		question,
		pagePath,
		pageUrl,
		contact
	});
	return {
		referenceId: created.id,
		status: 'open',
		createdAt: created.createdAt
	};
}

export async function listWorkspaceReaderEscalations(
	workspaceSlug: string,
	limit = 50
): Promise<ReaderEscalationEntry[]> {
	return listReaderEscalations(workspaceSlug, limit);
}
