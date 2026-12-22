import { normalizeSegment } from '../../domain/page/page-path.js';
import {
	docsSnippetInputSchema,
	type DocsSnippetInput
} from '../../domain/docs/docs-snippet.schema.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import {
	readWorkspaceSettingValue,
	writeWorkspaceSettingValue
} from '../repositories/settings.repo.js';
import { findWorkspaceBySlug } from '../repositories/workspace.repo.js';

export const DOCS_SNIPPETS_SETTING_KEY = 'docs-snippets';

export interface DocsSnippet {
	name: string;
	title: string;
	content: string;
	updatedAt: string;
}

interface StoredSnippetsSetting {
	snippets?: unknown;
}

function parseSnippetsSetting(raw: unknown): DocsSnippet[] {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
	const list = (raw as StoredSnippetsSetting).snippets;
	if (!Array.isArray(list)) return [];
	const snippets: DocsSnippet[] = [];
	for (const item of list) {
		if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
		const record = item as Record<string, unknown>;
		const name = typeof record.name === 'string' ? normalizeSegment(record.name) : '';
		const content = typeof record.content === 'string' ? record.content : '';
		if (!name || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || !content) continue;
		snippets.push({
			name,
			title: typeof record.title === 'string' ? record.title : '',
			content,
			updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : ''
		});
	}
	return snippets.sort((a, b) => a.name.localeCompare(b.name));
}

async function writeSnippets(workspaceSlug: string, snippets: DocsSnippet[]): Promise<void> {
	await writeWorkspaceSettingValue(workspaceSlug, DOCS_SNIPPETS_SETTING_KEY, { snippets });
}

export async function listWorkspaceDocsSnippets(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<DocsSnippet[]> {
	const raw = await readWorkspaceSettingValue(workspaceSlug, DOCS_SNIPPETS_SETTING_KEY);
	return parseSnippetsSetting(raw);
}

export async function saveWorkspaceDocsSnippet(
	input: DocsSnippetInput,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<DocsSnippet> {
	const parsed = docsSnippetInputSchema.safeParse(input);
	if (!parsed.success) {
		throw new Error(parsed.error.issues[0]?.message || 'Invalid snippet');
	}
	const workspace = await findWorkspaceBySlug(workspaceSlug);
	if (!workspace) throw new Error(`Workspace "${workspaceSlug}" not found`);
	const existing = await listWorkspaceDocsSnippets(workspace.slug);
	const next: DocsSnippet = {
		name: parsed.data.name,
		title: parsed.data.title,
		content: parsed.data.content,
		updatedAt: new Date().toISOString()
	};
	const filtered = existing.filter((item) => item.name !== next.name);
	filtered.push(next);
	await writeSnippets(workspace.slug, filtered.sort((a, b) => a.name.localeCompare(b.name)));
	return next;
}

export async function deleteWorkspaceDocsSnippet(
	nameRaw: string,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ deleted: boolean; name: string }> {
	const name = normalizeSegment(nameRaw);
	const existing = await listWorkspaceDocsSnippets(workspaceSlug);
	const next = existing.filter((item) => item.name !== name);
	const deleted = next.length !== existing.length;
	if (deleted) await writeSnippets(workspaceSlug, next);
	return { deleted, name };
}

export async function getWorkspaceDocsSnippetMap(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<Record<string, string>> {
	const snippets = await listWorkspaceDocsSnippets(workspaceSlug);
	return Object.fromEntries(snippets.map((snippet) => [snippet.name, snippet.content]));
}
