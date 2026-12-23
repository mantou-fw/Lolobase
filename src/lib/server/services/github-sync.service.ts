import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { DocsManifest } from '../../domain/docs/docs-manifest.js';
import {
	normalizeStoredDocsManifest,
	parseDocsManifest
} from '../../domain/docs/docs-manifest.js';
import {
	isValidPagePath,
	isReservedPath,
	normalizePagePath,
	normalizeSegment
} from '../../domain/page/page-path.js';
import { extractInternalLinks } from '../../domain/page/page-links.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getServerConfig } from '../config/env.js';
import { findProposalBySourceKey, insertEditProposal } from '../repositories/approval.repo.js';
import {
	claimGitHubDelivery,
	completeGitHubDelivery,
	failGitHubDelivery,
	getGitHubSyncState,
	hasGitHubSyncedCommit,
	markGitHubSyncResyncRequired,
	recordGitHubSyncState,
	type GitHubSyncStateEntry
} from '../repositories/github-sync.repo.js';
import {
	findAllPages,
	findPageByPath,
	insertPage,
	updatePageRecord,
	type PageRow
} from '../repositories/page.repo.js';
import { getNextVersionNumber } from '../repositories/version.repo.js';
import {
	findWorkspaceBySlug,
	findWorkspaceDocsManifestBySlug
} from '../repositories/workspace.repo.js';
import { importWorkspaceDocsManifest } from './docs-manifest.service.js';
import {
	isMarkdownDocPath,
	isOpenApiCandidatePath,
	isOpenApiSpecPath,
	mapDocsFilePathToPagePath,
	normalizeDocsInputPath,
	normalizeDocsRoot,
	parseDocFile,
	validateDocsSet,
	validateManifestOpenApiContent,
	type DocsValidationFile,
	type DocsValidationResult
} from './docs-validation.service.js';
import { parseOpenApiDocument } from './openapi.service.js';

export const MAX_WEBHOOK_BODY_BYTES = 1_000_000;
export const MAX_SYNC_FILE_BYTES = 2_000_000;
const MAX_PR_FILES = 500;
export const MAX_PUSH_FILES = 500;
const MAX_GITHUB_API_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_GITHUB_COMPARE_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_GITHUB_PR_FILES_RESPONSE_BYTES = 2 * 1024 * 1024;
const ALLOWED_PR_ACTIONS = new Set(['opened', 'synchronize', 'reopened', 'ready_for_review']);

export interface GitHubWebhookReport {
	event: string;
	action: string;
	status: 'processed' | 'ignored' | 'rejected' | 'failed';
	ok: boolean;
	deliveryId?: string;
	stale?: boolean;
	duplicate?: boolean;
	truncated: boolean;
	workspace?: string;
	repo?: string;
	branch?: string;
	sha?: string;
	ignoredReason?: string;
	files: {
		added: string[];
		modified: string[];
		removed: string[];
		synced: string[];
		ignored: string[];
	};
	pages: {
		created: string[];
		updated: string[];
		unchanged: string[];
		deleted: string[];
	};
	manifest: { path: string; updated: boolean; errors: string[] } | null;
	validation: DocsValidationResult | null;
	autopilot: {
		triggered: boolean;
		created?: boolean;
		proposalId?: string;
		proposalStatus?: string;
		targetPagePath?: string;
		reason?: string;
	} | null;
	errors: string[];
}

type SyncFetch = typeof fetch;

interface RepoMapping {
	workspaceSlug?: string;
	branches?: string[];
	docsRoot?: string;
}

const repoMappingSchema = z
	.object({
		workspaceSlug: z.string().trim().min(1).max(80).optional(),
		branches: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
		docsRoot: z.string().trim().max(255).optional()
	})
	.strict();

const repoMappingConfigSchema = z.record(
	z.string().trim().min(1).max(300),
	repoMappingSchema
);

interface ResolvedSyncConfig {
	mappings: Record<string, RepoMapping>;
	mappingRestricted: boolean;
	defaultWorkspaceSlug: string;
	apiUrl: string;
	token: string;
}

function parseSyncConfig(): ResolvedSyncConfig {
	const config = getServerConfig();
	let mappings: Record<string, RepoMapping> = {};
	if (config.githubSyncReposJson) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(config.githubSyncReposJson);
		} catch {
			throw new Error('GITHUB_SYNC_REPOS_JSON is not valid JSON');
		}
		const result = repoMappingConfigSchema.safeParse(parsed);
		if (!result.success) {
			throw new Error('GITHUB_SYNC_REPOS_JSON does not match the repository mapping schema');
		}
		mappings = result.data;
	}
	const defaultWorkspaceSlug = normalizeSegment(config.githubSyncWorkspaceSlug) || DEFAULT_WORKSPACE_SLUG;
	return {
		mappings,
		mappingRestricted: Boolean(config.githubSyncReposJson),
		defaultWorkspaceSlug,
		apiUrl: config.githubApiUrl.replace(/\/+$/, ''),
		token: config.githubSyncToken
	};
}

export function verifyGitHubWebhookSignature(
	rawBody: Uint8Array | string,
	signatureHeader: string | null | undefined,
	secret: string
): boolean {
	if (!secret || !signatureHeader) return false;
	const match = /^sha256=([0-9a-f]{64})$/i.exec(signatureHeader.trim());
	if (!match) return false;
	const expected = createHmac('sha256', secret)
		.update(typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : Buffer.from(rawBody))
		.digest();
	let provided: Buffer;
	try {
		provided = Buffer.from(match[1]!, 'hex');
	} catch {
		return false;
	}
	if (provided.length !== expected.length) return false;
	try {
		return timingSafeEqual(provided, expected);
	} catch {
		return false;
	}
}

function emptyReport(event: string, action = 'unknown'): GitHubWebhookReport {
	return {
		event,
		action,
		status: 'processed',
		ok: true,
		truncated: false,
		files: { added: [], modified: [], removed: [], synced: [], ignored: [] },
		pages: { created: [], updated: [], unchanged: [], deleted: [] },
		manifest: null,
		validation: null,
		autopilot: null,
		errors: []
	};
}

function ignoredReport(
	event: string,
	action: string,
	reason: string,
	partial: Partial<GitHubWebhookReport> = {}
): GitHubWebhookReport {
	return {
		...emptyReport(event, action),
		...partial,
		status: 'ignored',
		ok: true,
		ignoredReason: reason
	};
}

function rejectedReport(
	event: string,
	action: string,
	errors: string[],
	partial: Partial<GitHubWebhookReport> = {}
): GitHubWebhookReport {
	return {
		...emptyReport(event, action),
		...partial,
		status: 'rejected',
		ok: false,
		errors
	};
}

function failedReport(
	event: string,
	action: string,
	errors: string[],
	partial: Partial<GitHubWebhookReport> = {}
): GitHubWebhookReport {
	return {
		...emptyReport(event, action),
		...partial,
		status: 'failed',
		ok: false,
		errors
	};
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function asString(value: unknown): string {
	return typeof value === 'string' ? value.trim() : '';
}

function asStringArray(value: unknown): string[] {
	return Array.isArray(value)
		? value.filter((item): item is string => typeof item === 'string')
		: [];
}

export function isValidRepoFullName(raw: string): boolean {
	const segments = raw.split('/');
	if (segments.length !== 2) return false;
	return segments.every(
		(segment) =>
			Boolean(segment) &&
			segment !== '.' &&
			segment !== '..' &&
			/^[A-Za-z0-9_.-]+$/.test(segment)
	);
}

function stableJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(',')}]`;
	if (value && typeof value === 'object') {
		const record = value as Record<string, unknown>;
		return `{${Object.keys(record)
			.sort()
			.map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
			.join(',')}}`;
	}
	return JSON.stringify(value) ?? 'null';
}

function sameStringSet(left: string[], right: string[]): boolean {
	if (left.length !== right.length) return false;
	const sortedLeft = [...left].sort();
	const sortedRight = [...right].sort();
	return sortedLeft.every((value, index) => value === sortedRight[index]);
}

function repoFullNameFromPayload(payload: Record<string, unknown>): string {
	const repository = asRecord(payload.repository);
	return asString(repository?.full_name);
}

function resolveMapping(
	config: ResolvedSyncConfig,
	repoFullName: string
): { workspaceSlug: string; branches: string[]; docsRoot: string; mapping: RepoMapping | null } | null {
	const key = Object.keys(config.mappings).find(
		(candidate) => candidate.toLowerCase() === repoFullName.toLowerCase()
	);
	const mapping = key ? config.mappings[key]! : null;
	if (config.mappingRestricted && !mapping) return null;
	const workspaceSlug =
		normalizeSegment(mapping?.workspaceSlug ?? config.defaultWorkspaceSlug) ||
		DEFAULT_WORKSPACE_SLUG;
	return {
		workspaceSlug,
		branches: mapping?.branches ?? [],
		docsRoot: normalizeDocsRoot(mapping?.docsRoot ?? ''),
		mapping
	};
}

function branchAllowed(branch: string, branches: string[]): boolean {
	return branches.length === 0 || branches.includes(branch);
}

function manifestCandidatePaths(docsRoot: string): string[] {
	return docsRoot ? [`${docsRoot}/docs.json`, 'docs.json'] : ['docs.json'];
}

function isInsideDocsRoot(filePath: string, docsRoot: string): boolean {
	return !docsRoot || filePath.startsWith(`${docsRoot}/`);
}

function githubHeaders(token: string): Record<string, string> {
	const headers: Record<string, string> = {
		Accept: 'application/vnd.github+json',
		'User-Agent': 'lolobase-github-sync'
	};
	if (token) headers.Authorization = `Bearer ${token}`;
	return headers;
}

async function readGitHubJsonLimited(
	response: Response,
	maxBytes: number,
	label = 'GitHub API'
): Promise<unknown> {
	const contentLength = Number.parseInt(response.headers.get('content-length') ?? '', 10);
	if (Number.isFinite(contentLength) && contentLength > maxBytes) {
		await response.body?.cancel().catch(() => undefined);
		throw new Error(`${label} response exceeded the size limit`);
	}
	if (!response.body) throw new Error(`${label} returned an empty response`);
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (!value) continue;
		total += value.byteLength;
		if (total > maxBytes) {
			await reader.cancel().catch(() => undefined);
			throw new Error(`${label} response exceeded the size limit`);
		}
		chunks.push(value);
	}
	const combined = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		combined.set(chunk, offset);
		offset += chunk.byteLength;
	}
	try {
		return JSON.parse(new TextDecoder().decode(combined));
	} catch {
		throw new Error(`${label} returned invalid JSON`);
	}
}

async function fetchGitHubContents(
	config: ResolvedSyncConfig,
	repoFullName: string,
	filePath: string,
	ref: string,
	fetchImpl: SyncFetch
): Promise<string> {
	const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
	const url = `${config.apiUrl}/repos/${repoFullName}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`;
	const response = await fetchImpl(url, {
		headers: githubHeaders(config.token),
		signal: AbortSignal.timeout(10_000)
	});
	if (!response.ok) {
		await response.body?.cancel().catch(() => undefined);
		throw new Error(`GitHub contents API returned HTTP ${response.status} for ${filePath}`);
	}
	const payload = asRecord(
		await readGitHubJsonLimited(response, MAX_GITHUB_API_RESPONSE_BYTES, 'GitHub contents API')
	);
	if (!payload) throw new Error(`GitHub contents API returned invalid JSON for ${filePath}`);
	if (asString(payload.type) && asString(payload.type) !== 'file') {
		throw new Error(`GitHub contents API returned non-file entry for ${filePath}`);
	}
	const rawContent = typeof payload.content === 'string' ? payload.content : '';
	const encoding = asString(payload.encoding).toLowerCase() || 'base64';
	let decoded: Buffer;
	if (encoding === 'base64') {
		decoded = Buffer.from(rawContent.replace(/\s+/g, ''), 'base64');
	} else {
		decoded = Buffer.from(rawContent, 'utf8');
	}
	if (decoded.byteLength > MAX_SYNC_FILE_BYTES) {
		throw new Error(`File ${filePath} exceeds the sync size limit`);
	}
	return decoded.toString('utf8');
}

interface GitHubChangedFile {
	filename: string;
	status: string;
}

async function fetchPullRequestFiles(
	config: ResolvedSyncConfig,
	repoFullName: string,
	pullNumber: number,
	fetchImpl: SyncFetch
): Promise<{ files: GitHubChangedFile[]; truncated: boolean }> {
	const changed: GitHubChangedFile[] = [];
	let truncated = false;
	for (let page = 1; page <= 5 && changed.length < MAX_PR_FILES; page += 1) {
		const url = `${config.apiUrl}/repos/${repoFullName}/pulls/${pullNumber}/files?per_page=100&page=${page}`;
		const response = await fetchImpl(url, {
			headers: githubHeaders(config.token),
			signal: AbortSignal.timeout(10_000)
		});
		if (!response.ok) {
			await response.body?.cancel().catch(() => undefined);
			throw new Error(`GitHub PR files API returned HTTP ${response.status}`);
		}
		const body = await readGitHubJsonLimited(
			response,
			MAX_GITHUB_PR_FILES_RESPONSE_BYTES,
			'GitHub PR files API'
		);
		if (!Array.isArray(body)) throw new Error('GitHub PR files API returned invalid JSON');
		const remaining = MAX_PR_FILES - changed.length;
		if (body.length > remaining || body.length > 100) truncated = true;
		const pageFiles = body
			.slice(0, Math.max(0, remaining))
			.map((entry) => {
				const item = asRecord(entry);
				return {
					filename: asString(item?.filename),
					status: asString(item?.status).toLowerCase() || 'modified'
				};
			})
			.filter((entry) => entry.filename);
		changed.push(...pageFiles);
		if (body.length < 100) break;
		if (page === 5 || changed.length >= MAX_PR_FILES) {
			truncated = true;
			break;
		}
	}
	return { files: changed, truncated };
}

interface PushChangeSet {
	added: string[];
	modified: string[];
	removed: string[];
	errors: string[];
}

function collectPushChanges(payload: Record<string, unknown>): PushChangeSet {
	const added = new Set<string>();
	const modified = new Set<string>();
	const removed = new Set<string>();
	const errors: string[] = [];
	const commits = [...asRecordArray(payload.commits), asRecord(payload.head_commit)].filter(
		(entry): entry is Record<string, unknown> => Boolean(entry)
	);
	for (const commit of commits) {
		for (const [field, target] of [
			['added', added],
			['modified', modified],
			['removed', removed]
		] as const) {
			for (const rawPath of asStringArray(commit[field])) {
				const normalized = normalizeDocsInputPath(rawPath);
				if (!normalized) {
					errors.push(`Rejected unsafe file path: ${rawPath}`);
					continue;
				}
				target.add(normalized);
			}
		}
	}
	return {
		added: [...added].sort(),
		modified: [...modified].sort(),
		removed: [...removed].sort(),
		errors
	};
}

function asRecordArray(value: unknown): Record<string, unknown>[] {
	return Array.isArray(value)
		? value
				.map(asRecord)
				.filter((entry): entry is Record<string, unknown> => Boolean(entry))
		: [];
}

interface FetchedDocsFile {
	path: string;
	content: string;
}

async function syncPageFromDocsFile(
	file: FetchedDocsFile,
	pagePath: string,
	workspaceSlug: string,
	repoFullName: string,
	sha: string,
	report: GitHubWebhookReport
): Promise<void> {
	const parsed = parseDocFile(file.path, file.content);
	if (!parsed.metadata) {
		report.errors.push(
			`Skipped ${file.path}: ${parsed.issues.map((item) => item.message).join('; ')}`
		);
		return;
	}
	const meta = parsed.metadata;
	const existing = await findPageByPath(pagePath, workspaceSlug);
	const now = new Date().toISOString();
	const reason = `GitHub sync ${repoFullName}@${sha.slice(0, 12)}: ${file.path}`;
	if (!existing) {
		await insertPage({
			workspaceId: workspaceSlug,
			path: pagePath,
			title: meta.title,
			description: meta.description,
			icon: meta.icon,
			content: meta.body,
			tags: meta.tags,
			publishState: meta.publishState,
			outboundTargets: extractInternalLinks(meta.body),
			now,
			reason,
			frontmatter: meta.frontmatter,
			visibility: meta.visibility ?? 'workspace'
		});
		report.pages.created.push(pagePath);
		report.files.synced.push(file.path);
		return;
	}
	const desiredVisibility = meta.visibility ?? existing.visibility;
	const mergedFrontmatter = {
		...existing.frontmatter,
		...meta.frontmatter,
		tags: meta.tags
	};
	const unchanged =
		existing.title === meta.title &&
		existing.description === meta.description &&
		existing.icon === meta.icon &&
		existing.content === meta.body &&
		existing.publishState === meta.publishState &&
		existing.visibility === desiredVisibility &&
		sameStringSet(existing.tags, meta.tags) &&
		stableJson(existing.frontmatter ?? {}) === stableJson(mergedFrontmatter);
	if (unchanged) {
		report.pages.unchanged.push(pagePath);
		report.files.synced.push(file.path);
		return;
	}
	await updatePageRecord({
		workspaceId: workspaceSlug,
		id: existing.id,
		path: existing.path,
		title: meta.title,
		description: meta.description,
		icon: meta.icon,
		content: meta.body,
		tags: meta.tags,
		publishState: meta.publishState,
		visibility: desiredVisibility,
		outboundTargets: extractInternalLinks(meta.body),
		frontmatter: meta.frontmatter,
		now,
		action: 'updated',
		reason
	});
	report.pages.updated.push(pagePath);
	report.files.synced.push(file.path);
}

async function unpublishRemovedPage(
	filePath: string,
	pagePath: string,
	workspaceSlug: string,
	repoFullName: string,
	sha: string,
	report: GitHubWebhookReport
): Promise<void> {
	const existing = await findPageByPath(pagePath, workspaceSlug);
	if (!existing) {
		report.files.ignored.push(filePath);
		return;
	}
	report.pages.deleted.push(pagePath);
	if (existing.publishState === 'draft') return;
	await updatePageRecord({
		workspaceId: workspaceSlug,
		id: existing.id,
		path: existing.path,
		title: existing.title,
		description: existing.description,
		icon: existing.icon,
		content: existing.content,
		tags: existing.tags,
		publishState: 'draft',
		visibility: existing.visibility,
		outboundTargets: extractInternalLinks(existing.content),
		frontmatter: existing.frontmatter,
		now: new Date().toISOString(),
		action: 'updated',
		reason: `GitHub sync ${repoFullName}@${sha.slice(0, 12)}: removed ${filePath} (unpublished)`
	});
}

async function validateWorkspaceDocs(
	slug: string,
	docsRoot: string,
	validationFiles: DocsValidationFile[],
	excludedPagePaths: Set<string> = new Set()
): Promise<DocsValidationResult> {
	const pages = await findAllPages(slug);
	const existingPagePaths = pages
		.map((page) => page.path)
		.filter((pagePath) => !excludedPagePaths.has(pagePath));
	return validateDocsSet(validationFiles, {
		docsRoot,
		existingPagePaths,
		validateManifestPageReferences: true
	});
}

function reportValidationErrors(report: GitHubWebhookReport): void {
	if (!report.validation) return;
	for (const item of report.validation.issues) {
		if (item.severity !== 'error') continue;
		const location = item.line ? `${item.path}:${item.line}` : item.path;
		report.errors.push(`${item.code} ${location}: ${item.message}`);
	}
}

function finalizeReport(report: GitHubWebhookReport): GitHubWebhookReport {
	report.files.added = [...new Set(report.files.added)].sort();
	report.files.modified = [...new Set(report.files.modified)].sort();
	report.files.removed = [...new Set(report.files.removed)].sort();
	report.files.synced = [...new Set(report.files.synced)].sort();
	report.files.ignored = [...new Set(report.files.ignored)].sort();
	report.pages.created = [...new Set(report.pages.created)].sort();
	report.pages.updated = [...new Set(report.pages.updated)].sort();
	report.pages.unchanged = [...new Set(report.pages.unchanged)].sort();
	report.pages.deleted = [...new Set(report.pages.deleted)].sort();
	report.errors = [...new Set(report.errors)];
	report.ok =
		report.status !== 'rejected' &&
		report.status !== 'failed' &&
		report.errors.length === 0 &&
		(report.validation ? report.validation.ok : true) &&
		(!report.manifest || report.manifest.errors.length === 0);
	return report;
}

function extractPushCommitAt(payload: Record<string, unknown>): string | null {
	const commits = [...asRecordArray(payload.commits), asRecord(payload.head_commit)].filter(
		(entry): entry is Record<string, unknown> => Boolean(entry)
	);
	let maxTime = 0;
	for (const commit of commits) {
		const raw = asString(commit.timestamp);
		if (!raw) continue;
		const parsed = Date.parse(raw);
		if (Number.isFinite(parsed) && parsed > maxTime) maxTime = parsed;
	}
	return maxTime > 0 ? new Date(maxTime).toISOString() : null;
}

type GitHubCompareResult =
	| {
			ok: true;
			status: string;
			aheadBy: number;
			behindBy: number;
	  }
	| { ok: false; reason: string };

async function fetchGitHubCompare(
	config: ResolvedSyncConfig,
	repoFullName: string,
	baseSha: string,
	headSha: string,
	fetchImpl: SyncFetch
): Promise<GitHubCompareResult> {
	try {
		const url = `${config.apiUrl}/repos/${repoFullName}/compare/${encodeURIComponent(baseSha)}...${encodeURIComponent(headSha)}`;
		const response = await fetchImpl(url, {
			headers: githubHeaders(config.token),
			signal: AbortSignal.timeout(10_000)
		});
		if (!response.ok) {
			await response.body?.cancel().catch(() => undefined);
			return { ok: false, reason: `GitHub compare API returned HTTP ${response.status}` };
		}
		let rawJson: unknown;
		try {
			rawJson = await readGitHubJsonLimited(
				response,
				MAX_GITHUB_COMPARE_RESPONSE_BYTES,
				'GitHub compare API'
			);
		} catch (error) {
			return {
				ok: false,
				reason: error instanceof Error ? error.message : 'GitHub compare API response invalid'
			};
		}
		const data = asRecord(rawJson);
		if (!data) return { ok: false, reason: 'GitHub compare API returned a non-object response' };
		const status = asString(data.status).toLowerCase();
		if (!status) return { ok: false, reason: 'GitHub compare API returned an ambiguous status' };
		return {
			ok: true,
			status,
			aheadBy: Number(data.ahead_by) || 0,
			behindBy: Number(data.behind_by) || 0
		};
	} catch (error) {
		return {
			ok: false,
			reason: error instanceof Error ? error.message : 'GitHub compare API request failed'
		};
	}
}

type PushFreshnessResult =
	| { kind: 'fresh' }
	| { kind: 'ignored'; noop?: boolean; reason: string }
	| { kind: 'failed'; reason: string; markResync: boolean };

async function evaluatePushFreshness(input: {
	config: ResolvedSyncConfig;
	repoFullName: string;
	branch: string;
	sha: string;
	beforeSha: string;
	forced: boolean;
	state: GitHubSyncStateEntry | null;
	fetchImpl: SyncFetch;
}): Promise<PushFreshnessResult> {
	const { state } = input;
	// Any already-synced SHA is immutable, including while a resync marker is set.
	if (
		(state?.lastSha && input.sha === state.lastSha) ||
		(await hasGitHubSyncedCommit(input.repoFullName, input.branch, input.sha))
	) {
		return {
			kind: 'ignored',
			noop: true,
			reason: `Push SHA ${input.sha.slice(0, 12)} was already synced; idempotent no-op`
		};
	}
	if (state?.resyncRequired) {
		// Only a retry of the exact pending failed SHA may proceed (and only
		// when it can pass normal freshness checks). Other pushes are blocked
		// until the pending push succeeds or an operator resets state.
		if (!state.resyncSha || state.resyncSha !== input.sha) {
			return {
				kind: 'failed',
				markResync: false,
				reason: `Pending resync blocked this push: ${state.resyncReason || 'previous push failed'}`
			};
		}
	}
	if (!state || !state.lastSha) return { kind: 'fresh' };
	if (
		!input.forced &&
		input.beforeSha &&
		state.lastSha &&
		input.beforeSha === state.lastSha
	) {
		return { kind: 'fresh' };
	}
	// Fail-closed: any other push must be explicitly confirmed as ahead by GitHub compare.
	const compare = await fetchGitHubCompare(
		input.config,
		input.repoFullName,
		state.lastSha,
		input.sha,
		input.fetchImpl
	);
	if (!compare.ok) {
		return {
			kind: 'failed',
			markResync: true,
			reason: `GitHub compare API unavailable or returned invalid data (${compare.reason}); refusing to sync`
		};
	}
	const pendingRetry = Boolean(state.resyncRequired);
	const resetGuidance = pendingRetry
		? `; pending resync marker for ${input.sha.slice(0, 12)} remains active; operator must run pnpm github:sync-reset --repo ${input.repoFullName} --branch ${input.branch} --reset after review before other pushes can sync`
		: '';
	if (compare.status === 'ahead') return { kind: 'fresh' };
	if (compare.status === 'identical') {
		return {
			kind: 'ignored',
			noop: true,
			reason: `Push SHA ${input.sha.slice(0, 12)} is identical to the last synced state${resetGuidance}`
		};
	}
	if (compare.status === 'behind' || compare.status === 'diverged') {
		return {
			kind: 'ignored',
			reason: `Push is ${compare.status} relative to last synced state ${state.lastSha.slice(0, 12)}${resetGuidance}`
		};
	}
	return {
		kind: 'failed',
		markResync: true,
		reason: `Unexpected GitHub compare status "${compare.status}"; refusing to sync`
	};
}

async function handlePush(
	payload: Record<string, unknown>,
	config: ResolvedSyncConfig,
	fetchImpl: SyncFetch
): Promise<GitHubWebhookReport> {
	const report = emptyReport('push', 'synchronize');
	const repoFullName = repoFullNameFromPayload(payload);
	if (!repoFullName || !isValidRepoFullName(repoFullName)) {
		return finalizeReport(rejectedReport('push', 'synchronize', ['Invalid repository full_name']));
	}
	const resolved = resolveMapping(config, repoFullName);
	if (!resolved) {
		return finalizeReport(
			ignoredReport('push', 'synchronize', 'Repository is not configured for sync', {
				repo: repoFullName
			})
		);
	}
	const ref = asString(payload.ref);
	const branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : '';
	if (!branch) {
		return finalizeReport(
			ignoredReport('push', 'synchronize', 'Only branch pushes are supported', {
				repo: repoFullName
			})
		);
	}
	if (!branchAllowed(branch, resolved.branches)) {
		return finalizeReport(
			ignoredReport('push', 'synchronize', `Branch "${branch}" is not configured for sync`, {
				repo: repoFullName,
				branch
			})
		);
	}
	const workspace = await findWorkspaceBySlug(resolved.workspaceSlug);
	if (!workspace) {
		return finalizeReport(
			rejectedReport('push', 'synchronize', [
				`Workspace "${resolved.workspaceSlug}" not found`
			], { repo: repoFullName, branch })
		);
	}
	const sha = asString(payload.after) || asString(asRecord(payload.head_commit)?.id);
	if (!sha) {
		return finalizeReport(
			rejectedReport('push', 'synchronize', ['Push payload is missing after/head sha'], {
				repo: repoFullName,
				branch,
				workspace: workspace.slug
			})
		);
	}
	report.repo = repoFullName;
	report.branch = branch;
	report.sha = sha;
	report.workspace = workspace.slug;
	const incomingCommitAt = extractPushCommitAt(payload);
	const beforeSha = asString(payload.before);
	const state = await getGitHubSyncState(repoFullName, branch);
	const freshness = await evaluatePushFreshness({
		config,
		repoFullName,
		branch,
		sha,
		beforeSha,
		forced: payload.forced === true,
		state,
		fetchImpl
	});
	if (freshness.kind === 'ignored') {
		return finalizeReport(
			ignoredReport('push', 'synchronize', freshness.reason, {
				repo: repoFullName,
				branch,
				sha,
				workspace: workspace.slug,
				stale: true,
				...(freshness.noop ? { duplicate: true } : {})
			})
		);
	}
	if (freshness.kind === 'failed') {
		if (freshness.markResync) {
			await markGitHubSyncResyncRequired({
				repo: repoFullName,
				branch,
				resyncSha: sha,
				reason: freshness.reason
			});
		}
		return finalizeReport(
			failedReport('push', 'synchronize', [freshness.reason], {
				repo: repoFullName,
				branch,
				sha,
				workspace: workspace.slug,
				stale: true
			})
		);
	}
	const effectiveBeforeSha = beforeSha || state?.lastSha || '';
	const changes = collectPushChanges(payload);
	const changedPathCount = new Set([
		...changes.added,
		...changes.modified,
		...changes.removed
	]).size;
	if (changedPathCount > MAX_PUSH_FILES) {
		const reason = `Push exceeds the maximum fan-out of ${MAX_PUSH_FILES} files (${changedPathCount} changed); manual resync required`;
		await markGitHubSyncResyncRequired({ repo: repoFullName, branch, reason });
		return finalizeReport(
			rejectedReport(
				'push',
				'synchronize',
				[reason],
				{ repo: repoFullName, branch, sha, workspace: workspace.slug }
			)
		);
	}
	report.files.added = changes.added;
	report.files.modified = changes.modified;
	report.files.removed = changes.removed;
	report.errors.push(...changes.errors);

	const docsRoot = resolved.docsRoot;
	const manifestCandidates = manifestCandidatePaths(docsRoot);
	const validationFiles: DocsValidationFile[] = [];
	const removedPagePaths = new Set<string>();
	const upsertFiles = new Map<string, string>();
	const removedFiles: string[] = [];
	const operationFailures: string[] = [];
	for (const filePath of [...changes.modified, ...changes.added]) upsertFiles.set(filePath, filePath);
	for (const filePath of changes.removed) removedFiles.push(filePath);

	const manifestFiles: Array<{ path: string; content: string }> = [];
	let ambiguousManifest = false;
	let pendingManifest: {
		path: string;
		parsedJson: unknown;
		unchanged: boolean;
	} | null = null;
	const removedOps: Array<{ filePath: string; pagePath: string }> = [];
	const markdownUpserts: Array<{ filePath: string; pagePath: string; content: string }> = [];
	const openApiSynced: string[] = [];

	// Fetch and schema-validate the manifest first, but do not persist it until
	// all candidate pages and page-reference checks have passed.
	for (const [filePath] of upsertFiles) {
		if (!manifestCandidates.includes(filePath)) continue;
		try {
			const content = await fetchGitHubContents(
				config,
				repoFullName,
				filePath,
				sha,
				fetchImpl
			);
			manifestFiles.push({ path: filePath, content });
			validationFiles.push({ path: filePath, content });
		} catch (error) {
			const message = error instanceof Error ? error.message : 'fetch failed';
			operationFailures.push(`${filePath}: ${message}`);
			report.manifest = { path: filePath, updated: false, errors: [message] };
		}
	}
	if (manifestFiles.length > 1) {
		ambiguousManifest = true;
		const ambiguousPaths = manifestFiles.map((file) => file.path).sort();
		report.manifest = {
			path: ambiguousPaths[0]!,
			updated: false,
			errors: [
				`Ambiguous docs.json manifest candidates in one push: ${ambiguousPaths.join(', ')}`
			]
		};
	} else if (manifestFiles.length === 1) {
		const manifestFile = manifestFiles[0]!;
		let parsedJson: unknown;
		let manifestErrors: string[] = [];
		try {
			parsedJson = JSON.parse(manifestFile.content);
		} catch (error) {
			manifestErrors = [
				`Invalid docs.json JSON: ${error instanceof Error ? error.message : 'parse failed'}`
			];
		}
		let validManifest: DocsManifest | null = null;
		if (!manifestErrors.length) {
			const parsed = parseDocsManifest(parsedJson);
			if (!parsed.success) {
				manifestErrors = parsed.issues;
			} else {
				const openApiIssues = validateManifestOpenApiContent(parsed.data);
				if (openApiIssues.length > 0) manifestErrors = openApiIssues;
				else validManifest = parsed.data;
			}
		}
		if (!validManifest) {
			report.manifest = {
				path: manifestFile.path,
				updated: false,
				errors: manifestErrors
			};
		} else {
			const currentRow = await findWorkspaceDocsManifestBySlug(workspace.slug);
			const current = normalizeStoredDocsManifest(currentRow?.docsManifest);
			const unchanged = current !== null && stableJson(current) === stableJson(validManifest);
			pendingManifest = {
				path: manifestFile.path,
				parsedJson,
				unchanged
			};
		}
	}

	for (const filePath of removedFiles) {
		const isManifest = manifestCandidates.includes(filePath);
		if (isManifest) {
			report.files.ignored.push(filePath);
			report.manifest = report.manifest ?? { path: filePath, updated: false, errors: [] };
			continue;
		}
		if (!isMarkdownDocPath(filePath)) {
			report.files.ignored.push(filePath);
			continue;
		}
		if (!isInsideDocsRoot(filePath, docsRoot)) {
			report.files.ignored.push(filePath);
			continue;
		}
		const pagePath = mapDocsFilePathToPagePath(filePath, docsRoot);
		if (!pagePath) {
			report.errors.push(`Unsafe docs path for removal: ${filePath}`);
			continue;
		}
		removedPagePaths.add(pagePath);
		removedOps.push({ filePath, pagePath });
	}

	for (const [filePath] of upsertFiles) {
		if (manifestCandidates.includes(filePath)) continue;
		if (isMarkdownDocPath(filePath)) {
			if (!isInsideDocsRoot(filePath, docsRoot)) {
				report.files.ignored.push(filePath);
				continue;
			}
			const pagePath = mapDocsFilePathToPagePath(filePath, docsRoot);
			if (!pagePath) {
				report.errors.push(`Unsafe docs path: ${filePath}`);
				continue;
			}
			let content: string;
			try {
				content = await fetchGitHubContents(config, repoFullName, filePath, sha, fetchImpl);
			} catch (error) {
				const message = error instanceof Error ? error.message : `Failed to fetch ${filePath}`;
				operationFailures.push(`${filePath}: ${message}`);
				report.errors.push(message);
				continue;
			}
			validationFiles.push({ path: filePath, content });
			markdownUpserts.push({ filePath, pagePath, content });
			continue;
		}
		if (isOpenApiCandidatePath(filePath)) {
			try {
				const content = await fetchGitHubContents(
					config,
					repoFullName,
					filePath,
					sha,
					fetchImpl
				);
				if (isOpenApiSpecPath(filePath, content)) {
					validationFiles.push({ path: filePath, content });
					openApiSynced.push(filePath);
				} else {
					report.files.ignored.push(filePath);
				}
			} catch (error) {
				const message = error instanceof Error ? error.message : `Failed to fetch ${filePath}`;
				operationFailures.push(`${filePath}: ${message}`);
				report.errors.push(message);
			}
			continue;
		}
		report.files.ignored.push(filePath);
	}

	report.validation = await validateWorkspaceDocs(
		workspace.slug,
		docsRoot,
		validationFiles,
		removedPagePaths
	);
	const manifestRefIssues = pendingManifest
		? (report.validation?.issues ?? []).filter(
				(item) => item.path === pendingManifest!.path && item.code === 'invalid_manifest'
			)
		: [];
	if (pendingManifest && manifestRefIssues.length > 0) {
		report.manifest = {
			path: pendingManifest.path,
			updated: false,
			errors: manifestRefIssues.map((item) => item.message)
		};
	}
	if (ambiguousManifest) pendingManifest = null;
	if (report.manifest?.errors.length) report.errors.push(...report.manifest.errors);
	reportValidationErrors(report);
	let finalized = finalizeReport(report);

	if (operationFailures.length > 0) {
		const reason = `GitHub sync file operation failed: ${operationFailures[0]}`;
		await markGitHubSyncResyncRequired({
			repo: repoFullName,
			branch,
			resyncSha: sha,
			reason
		});
		finalized.status = 'failed';
		finalized.ok = false;
		return finalized;
	}
	if (ambiguousManifest || (pendingManifest && manifestRefIssues.length > 0)) {
		// Ambiguous manifest candidates or manifest page-reference validation
		// failed: do not persist the manifest, do not mutate pages, and do not
		// advance sync state. Delivery fails and can be retried with the same
		// failed delivery ID.
		finalized.status = 'failed';
		finalized.ok = false;
		return finalized;
	}

	report.files.synced.push(...openApiSynced);
	if (pendingManifest) {
		if (!pendingManifest.unchanged) {
			try {
				await importWorkspaceDocsManifest(workspace.slug, pendingManifest.parsedJson);
			} catch (error) {
				const message = error instanceof Error ? error.message : 'manifest import failed';
				operationFailures.push(`${pendingManifest.path}: ${message}`);
				report.manifest = {
					path: pendingManifest.path,
					updated: false,
					errors: [message]
				};
				pendingManifest = null;
			}
		}
		if (pendingManifest) {
			report.files.synced.push(pendingManifest.path);
			report.manifest = {
				path: pendingManifest.path,
				updated: !pendingManifest.unchanged,
				errors: []
			};
		}
	}

	for (const operation of removedOps) {
		try {
			await unpublishRemovedPage(
				operation.filePath,
				operation.pagePath,
				workspace.slug,
				repoFullName,
				sha,
				report
			);
		} catch (error) {
			const message = error instanceof Error ? error.message : 'removal failed';
			operationFailures.push(`${operation.filePath}: ${message}`);
			report.errors.push(`Failed to unpublish ${operation.filePath}: ${message}`);
		}
	}
	for (const upsert of markdownUpserts) {
		try {
			await syncPageFromDocsFile(
				{ path: upsert.filePath, content: upsert.content },
				upsert.pagePath,
				workspace.slug,
				repoFullName,
				sha,
				report
			);
		} catch (error) {
			const message = error instanceof Error ? error.message : 'page write failed';
			operationFailures.push(`${upsert.filePath}: ${message}`);
			report.errors.push(`Failed to write ${upsert.filePath}: ${message}`);
		}
	}
	finalized = finalizeReport(report);
	if (operationFailures.length > 0) {
		const reason = `GitHub sync file operation failed: ${operationFailures[0]}`;
		await markGitHubSyncResyncRequired({
			repo: repoFullName,
			branch,
			resyncSha: sha,
			reason
		});
		finalized.status = 'failed';
		finalized.ok = false;
		return finalized;
	}
	if (finalized.status === 'processed') {
		await recordGitHubSyncState({
			repo: repoFullName,
			branch,
			sha,
			beforeSha: effectiveBeforeSha,
			commitAt: incomingCommitAt
		});
	}
	return finalized;
}
function buildAutopilotSuggestion(input: {
	repo: string;
	pullNumber: number;
	title: string;
	headSha: string;
	changedFiles: string[];
	endpoints: string[];
	validationErrors: string[];
}): string {
	const lines: string[] = [
		'## Autopilot PR suggestions',
		'',
		`- Repository: \`${input.repo}\``,
		`- Pull request: #${input.pullNumber} — ${input.title || '(untitled)'}`,
		`- Head SHA: \`${input.headSha}\``,
		'',
		'### Changed files',
		...input.changedFiles.map((file) => `- \`${file}\``)
	];
	if (input.endpoints.length > 0) {
		lines.push('', '### API endpoints changed', ...input.endpoints.map((endpoint) => `- \`${endpoint}\``));
	}
	lines.push('', '### Suggested documentation updates');
	if (input.endpoints.length > 0) {
		lines.push('- Document the affected API endpoints, request/response schemas, and auth requirements.');
	}
	if (input.changedFiles.some((file) => file.startsWith('src/'))) {
		lines.push('- Review code changes under `src/` for behavior, configuration, or setup documentation updates.');
	}
	if (input.changedFiles.some((file) => /(?:^|\/)docs\/api\//i.test(file))) {
		lines.push('- Update the API reference section for changed `docs/api/**` content.');
	}
	if (input.validationErrors.length > 0) {
		lines.push(
			'',
			'### Validation notes',
			...input.validationErrors.map((error) => `- ${error}`)
		);
	}
	return lines.join('\n');
}

function selectAutopilotTargetPath(
	workspaceManifest: DocsManifest | null,
	changedFiles: string[],
	pages: PageRow[],
	docsRoot: string,
	pullNumber: number
): string {
	const existingPaths = new Set(pages.map((page) => page.path));
	const candidates: string[] = [];
	const manifestPage = workspaceManifest?.openapi?.page;
	if (manifestPage && isValidPagePath(manifestPage) && !isReservedPath(manifestPage)) {
		candidates.push(normalizePagePath(manifestPage));
	}
	for (const file of [...changedFiles].sort()) {
		if (!isMarkdownDocPath(file)) continue;
		const mapped = mapDocsFilePathToPagePath(file, docsRoot);
		if (mapped) candidates.push(mapped);
	}
	candidates.push('docs/api', 'api');
	for (const candidate of candidates) {
		const normalized = normalizePagePath(candidate);
		if (normalized && existingPaths.has(normalized)) return normalized;
	}
	const preferred = candidates.find((candidate) => {
		const normalized = normalizePagePath(candidate);
		return Boolean(normalized) && !isReservedPath(normalized) && isValidPagePath(normalized);
	});
	if (preferred) return normalizePagePath(preferred);
	const fallback = `docs/autopilot-pr-${pullNumber}`;
	return normalizePagePath(fallback);
}

async function handlePullRequest(
	payload: Record<string, unknown>,
	config: ResolvedSyncConfig,
	fetchImpl: SyncFetch
): Promise<GitHubWebhookReport> {
	const pullRequest = asRecord(payload.pull_request);
	const action = asString(payload.action) || 'opened';
	const report = emptyReport('pull_request', action);
	const baseRepo = repoFullNameFromPayload(payload);
	if (!pullRequest || !baseRepo || !isValidRepoFullName(baseRepo)) {
		return finalizeReport(
			rejectedReport('pull_request', action, ['Invalid pull_request payload or repository'])
		);
	}
	if (!ALLOWED_PR_ACTIONS.has(action)) {
		return finalizeReport(
			ignoredReport('pull_request', action, `Unsupported pull_request action: ${action}`, {
				repo: baseRepo
			})
		);
	}
	const head = asRecord(pullRequest.head);
	const base = asRecord(pullRequest.base);
	const headRepoRaw = asString(asRecord(head?.repo)?.full_name);
	const headSha = asString(head?.sha);
	const baseRef = asString(base?.ref);
	if (!baseRef) {
		return finalizeReport(
			rejectedReport('pull_request', action, ['Pull request payload is missing base.ref'], {
				repo: baseRepo,
				branch: baseRef,
				sha: headSha
			})
		);
	}
	if (!headRepoRaw || !isValidRepoFullName(headRepoRaw)) {
		return finalizeReport(
			ignoredReport('pull_request', action, 'Pull request head repository is unavailable or invalid', {
				repo: baseRepo,
				branch: baseRef,
				sha: headSha
			})
		);
	}
	const headRepo = headRepoRaw;
	const pullNumber = Number(pullRequest.number ?? payload.number);
	if (!Number.isFinite(pullNumber) || pullNumber <= 0 || !headSha) {
		return finalizeReport(
			rejectedReport('pull_request', action, ['Pull request payload is missing number or head sha'], {
				repo: baseRepo
			})
		);
	}
	const baseMapping = resolveMapping(config, baseRepo);
	const headMapping = resolveMapping(config, headRepo);
	if (!baseMapping || !headMapping) {
		return finalizeReport(
			ignoredReport('pull_request', action, 'Repository is not configured for sync', {
				repo: baseRepo,
				sha: headSha
			})
		);
	}
	const resolved = {
		...baseMapping,
		docsRoot: baseMapping.docsRoot || headMapping.docsRoot
	};
	if (!branchAllowed(baseRef, resolved.branches)) {
		return finalizeReport(
			ignoredReport('pull_request', action, `Branch "${baseRef}" is not configured for sync`, {
				repo: baseRepo,
				branch: baseRef,
				sha: headSha
			})
		);
	}
	const workspace = await findWorkspaceBySlug(resolved.workspaceSlug);
	if (!workspace) {
		return finalizeReport(
			rejectedReport('pull_request', action, [
				`Workspace "${resolved.workspaceSlug}" not found`
			], { repo: baseRepo, branch: baseRef, sha: headSha })
		);
	}
	report.repo = baseRepo;
	report.branch = baseRef;
	report.sha = headSha;
	report.workspace = workspace.slug;

	const branchSyncState = await getGitHubSyncState(baseRepo, baseRef);
	if (branchSyncState?.resyncRequired) {
		const reason = `Manual resync required before PR processing: ${branchSyncState.resyncReason || 'pending sync failure'}`;
		return finalizeReport(
			failedReport('pull_request', action, [reason], {
				repo: baseRepo,
				branch: baseRef,
				sha: headSha,
				workspace: workspace.slug
			})
		);
	}

	const sourceKey = `github_pr:${baseRepo}#${pullNumber}:${headSha}`;
	const existingProposal = await findProposalBySourceKey(sourceKey, workspace.slug);
	if (existingProposal) {
		report.autopilot = {
			triggered: true,
			created: false,
			proposalId: existingProposal.id,
			proposalStatus: existingProposal.status,
			targetPagePath: existingProposal.pagePath
		};
		return finalizeReport(report);
	}

	let prFiles: GitHubChangedFile[];
	try {
		const fetched = await fetchPullRequestFiles(config, baseRepo, pullNumber, fetchImpl);
		prFiles = fetched.files;
		report.truncated = fetched.truncated;
	} catch (error) {
		report.errors.push(error instanceof Error ? error.message : 'Failed to fetch PR files');
		report.status = 'failed';
		return finalizeReport({ ...report, ok: false });
	}
	const docsRoot = resolved.docsRoot;
	const manifestCandidates = manifestCandidatePaths(docsRoot);
	const normalizedChanged: string[] = [];
	const filesByStatus = { added: [] as string[], modified: [] as string[], removed: [] as string[] };
	for (const file of prFiles) {
		const normalized = normalizeDocsInputPath(file.filename);
		if (!normalized) {
			report.errors.push(`Rejected unsafe file path: ${file.filename}`);
			continue;
		}
		normalizedChanged.push(normalized);
		if (file.status === 'removed') filesByStatus.removed.push(normalized);
		else if (file.status === 'added') filesByStatus.added.push(normalized);
		else filesByStatus.modified.push(normalized);
	}
	report.files.added = filesByStatus.added.sort();
	report.files.modified = filesByStatus.modified.sort();
	report.files.removed = filesByStatus.removed.sort();
	const validationFiles: DocsValidationFile[] = [];
	const fetchedSpecs = new Map<string, string>();
	const prOperationFailures: string[] = [];
	for (const filePath of normalizedChanged) {
		const isRelevant =
			isMarkdownDocPath(filePath) ||
			manifestCandidates.includes(filePath) ||
			isOpenApiCandidatePath(filePath);
		if (!isRelevant) continue;
		if (isMarkdownDocPath(filePath) && !isInsideDocsRoot(filePath, docsRoot)) {
			report.files.ignored.push(filePath);
			continue;
		}
		if (filesByStatus.removed.includes(filePath)) continue;
		try {
			const content = await fetchGitHubContents(config, headRepo, filePath, headSha, fetchImpl);
			if (isOpenApiSpecPath(filePath, content)) {
				validationFiles.push({ path: filePath, content });
				report.files.synced.push(filePath);
				fetchedSpecs.set(filePath, content);
			} else if (
				isMarkdownDocPath(filePath) ||
				manifestCandidates.includes(filePath)
			) {
				validationFiles.push({ path: filePath, content });
				report.files.synced.push(filePath);
			} else {
				report.files.ignored.push(filePath);
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : `Failed to fetch ${filePath}`;
			prOperationFailures.push(`${filePath}: ${message}`);
			report.errors.push(message);
		}
	}
	if (prOperationFailures.length > 0) {
		report.status = 'failed';
		return finalizeReport({ ...report, ok: false });
	}
	const removedPagePaths = new Set<string>();
	for (const filePath of filesByStatus.removed) {
		if (!isMarkdownDocPath(filePath) || !isInsideDocsRoot(filePath, docsRoot)) continue;
		const pagePath = mapDocsFilePathToPagePath(filePath, docsRoot);
		if (pagePath) removedPagePaths.add(pagePath);
	}
	report.validation = await validateWorkspaceDocs(
		workspace.slug,
		docsRoot,
		validationFiles,
		removedPagePaths
	);
	reportValidationErrors(report);

	const apiSpecChanged = normalizedChanged.some(
		(filePath) =>
			/(?:^|\/)openapi[^/]*\.(?:json|ya?ml)$/i.test(filePath) ||
			/(?:^|\/)docs\/api\//i.test(filePath) ||
			( Boolean(docsRoot) && filePath.startsWith(`${docsRoot}/api/`) ) ||
			/\.openapi\.(?:json|ya?ml)$/i.test(filePath) ||
			fetchedSpecs.has(filePath)
	);
	const coreChanged = normalizedChanged.some((filePath) => filePath.startsWith('src/'));
	if (!apiSpecChanged && !coreChanged) {
		report.autopilot = {
			triggered: false,
			reason: 'No API spec or core code changes'
		};
		return finalizeReport(report);
	}

	const endpoints = new Set<string>();
	for (const [filePath, content] of fetchedSpecs) {
		try {
			const summary = parseOpenApiDocument(content);
			for (const operation of summary.operations) {
				endpoints.add(`${operation.method.toUpperCase()} ${operation.path}`);
			}
		} catch (error) {
			report.errors.push(
				`OpenAPI parse failed for ${filePath}: ${error instanceof Error ? error.message : 'invalid spec'}`
			);
		}
	}
	const workspaceManifest = await (async () => {
		const row = await findWorkspaceDocsManifestBySlug(workspace.slug);
		return normalizeStoredDocsManifest(row?.docsManifest);
	})();
	const pages = await findAllPages(workspace.slug);
	const targetPagePath = selectAutopilotTargetPath(
		workspaceManifest,
		normalizedChanged,
		pages,
		docsRoot,
		pullNumber
	);
	const existingPage = await findPageByPath(targetPagePath, workspace.slug);
	const validationErrors = report.validation
		? report.validation.issues.map(
				(item) => `${item.code} ${item.path}${item.line ? `:${item.line}` : ''}: ${item.message}`
			)
		: [];
	const prTitle = asString(pullRequest.title) || `PR #${pullNumber}`;
	const suggestion = buildAutopilotSuggestion({
		repo: baseRepo,
		pullNumber,
		title: prTitle,
		headSha,
		changedFiles: [...normalizedChanged].sort(),
		endpoints: [...endpoints].sort(),
		validationErrors
	});
	const suggestedDiff = [
		`--- a/${targetPagePath}`,
		`+++ b/${targetPagePath}`,
		`@@ -1,0 +1,${suggestion.split('\n').length} @@`,
		...suggestion.split('\n').map((line) => `+${line}`),
		''
	].join('\n');
	const proposedContent = existingPage
		? `${existingPage.content.trimEnd()}\n\n${suggestion}\n`
		: `# ${prTitle}\n\n${suggestion}\n`;
	const baseVersionNumber = existingPage
		? Math.max(0, (await getNextVersionNumber(existingPage.id, workspace.slug)) - 1)
		: 0;
	const sourceMetadata: Record<string, unknown> = {
		kind: 'github_pr_autopilot',
		repo: baseRepo,
		headRepo,
		prNumber: pullNumber,
		headSha,
		title: prTitle,
		changedFiles: [...normalizedChanged].sort(),
		endpoints: [...endpoints].sort(),
		validationErrors,
		suggestedDiff,
		targetPagePath,
		...(existingPage ? {} : { visibility: 'workspace' })
	};
	let createdProposal;
	try {
		createdProposal = await insertEditProposal({
			workspaceId: workspace.slug,
			pageId: existingPage?.id ?? '',
			pagePath: targetPagePath,
			baseVersionNumber,
			proposedTitle:
				existingPage?.title ?? `API Documentation Updates (PR #${pullNumber})`,
			proposedDescription:
				existingPage?.description ?? `Autopilot suggestions for ${baseRepo} PR #${pullNumber}`,
			proposedIcon: existingPage?.icon ?? '',
			proposedContent,
			proposedTags: existingPage?.tags ?? ['autopilot'],
			proposedPublishState: existingPage?.publishState ?? 'draft',
			reason: `Autopilot suggestion for PR #${pullNumber}: ${prTitle}`,
			authorId: '',
			authorName: 'GitHub Autopilot',
			source: 'github_pr_autopilot',
			sourceKey,
			sourceMetadata,
			now: new Date().toISOString()
		});
	} catch (error) {
		const duplicate = await findProposalBySourceKey(sourceKey, workspace.slug);
		if (duplicate) {
			report.autopilot = {
				triggered: true,
				created: false,
				proposalId: duplicate.id,
				proposalStatus: duplicate.status,
				targetPagePath: duplicate.pagePath
			};
			return finalizeReport(report);
		}
		throw error;
	}
	report.autopilot = {
		triggered: true,
		created: true,
		proposalId: createdProposal.id,
		proposalStatus: createdProposal.status,
		targetPagePath
	};
	return finalizeReport(report);
}

export async function processGitHubEvent(
	eventName: string,
	payload: unknown,
	options: { fetchImpl?: SyncFetch; deliveryId?: string } = {}
): Promise<GitHubWebhookReport> {
	const event = eventName.trim().toLowerCase();
	const body = asRecord(payload);
	if (event !== 'ping' && event !== 'push' && event !== 'pull_request') {
		return finalizeReport(
			ignoredReport(event || 'unknown', 'ignored', 'Unsupported GitHub webhook event')
		);
	}
	if (!body && event !== 'ping') {
		return finalizeReport(rejectedReport(event, 'invalid', ['Webhook payload must be a JSON object']));
	}
	const deliveryId = options.deliveryId?.trim() ?? '';
	const action =
		event === 'pull_request'
			? asString(body?.action) || 'opened'
			: event === 'push'
				? 'synchronize'
				: 'ping';
	let claimedDeliveryId = '';
	let claimToken = '';
	if (deliveryId) {
		const repo = body ? repoFullNameFromPayload(body) : '';
		const ref = asString(body?.ref);
		const prBase = asRecord(asRecord(body?.pull_request)?.base);
		const branch =
			event === 'push'
				? ref.startsWith('refs/heads/')
					? ref.slice('refs/heads/'.length)
					: ''
				: event === 'pull_request'
					? asString(prBase?.ref)
					: '';
		const claim = await claimGitHubDelivery({ deliveryId, event, repo, branch });
		if (!claim.claimed) {
			return finalizeReport(
				ignoredReport(
					event,
					action,
					claim.reason === 'completed'
						? 'Duplicate webhook delivery'
						: 'Webhook delivery is already being processed',
					{
						deliveryId,
						...(repo ? { repo } : {}),
						...(claim.reason === 'completed' ? {} : { stale: true })
					}
				)
			);
		}
		claimedDeliveryId = deliveryId;
		claimToken = claim.claimToken ?? '';
	}
	try {
		if (event === 'ping') {
			const report = emptyReport('ping', 'ping');
			report.ok = true;
			report.deliveryId = deliveryId || undefined;
			const finalized = finalizeReport(report);
			if (claimedDeliveryId) await completeGitHubDelivery(claimedDeliveryId, claimToken);
			return finalized;
		}
		const config = parseSyncConfig();
		const fetchImpl = options.fetchImpl ?? globalThis.fetch;
		const report =
			event === 'push'
				? await handlePush(body!, config, fetchImpl)
				: await handlePullRequest(body!, config, fetchImpl);
		if (deliveryId) report.deliveryId = deliveryId;
		if (claimedDeliveryId) {
			if (report.status === 'failed') {
				await failGitHubDelivery(claimedDeliveryId, claimToken);
			} else {
				await completeGitHubDelivery(claimedDeliveryId, claimToken);
			}
		}
		return report;
	} catch (error) {
		if (claimedDeliveryId) {
			await failGitHubDelivery(claimedDeliveryId, claimToken).catch(() => undefined);
		}
		throw error;
	}
}
