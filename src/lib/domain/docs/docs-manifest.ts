import { z } from 'zod';
import {
	isReservedPath,
	isValidPagePath,
	isValidSegment,
	normalizePagePath,
	normalizeSegment
} from '../page/page-path.js';

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
export const docsHexColorSchema = z
	.string()
	.trim()
	.regex(HEX_COLOR_RE, 'Color must be a valid hex color (e.g. #0ea5e9)');

function isSafeManifestUrl(value: string): boolean {
	const trimmed = value.trim();
	if (!trimmed || /[\u0000-\u001f\u007f\\]/.test(trimmed)) return false;
	if (trimmed.startsWith('//')) return false;
	if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
		if (!/^https?:\/\//i.test(trimmed)) return false;
		try {
			const parsed = new URL(trimmed);
			return (
				(parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname)
			);
		} catch {
			return false;
		}
	}
	if (/\s/.test(trimmed)) return false;
	return (
		trimmed.startsWith('/') ||
		trimmed.startsWith('./') ||
		trimmed.startsWith('../') ||
		/^[A-Za-z0-9._~\-/]+$/.test(trimmed)
	);
}

export const docsAssetUrlSchema = z
	.string()
	.trim()
	.min(1, 'URL is required')
	.max(500)
	.refine(isSafeManifestUrl, 'URL must be a relative path or an http(s) URL');

export function isSafeRelativeManifestPath(raw: string): boolean {
	const trimmed = raw.trim();
	if (!trimmed || /[\u0000-\u001f\u007f\\]/.test(trimmed)) return false;
	if (trimmed.startsWith('//')) return false;
	if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return false;
	if (/[?#]/.test(trimmed)) return false;
	const rawSegments = trimmed.replace(/^\/+|\/+$/g, '').split('/');
	if (rawSegments.some((segment) => !segment || segment.trim().startsWith('_'))) return false;
	if (rawSegments.some((segment) => segment.trim() === '.' || segment.trim() === '..')) return false;
	const normalized = normalizePagePath(trimmed);
	if (!normalized || !isValidPagePath(normalized) || isReservedPath(normalized)) return false;
	return true;
}

export const manifestPagePathSchema = z
	.string()
	.trim()
	.min(1)
	.max(255)
	.refine(isSafeRelativeManifestPath, 'Path must be a safe relative wiki page path')
	.transform((value) => normalizePagePath(value));

function isSafeExcludePattern(raw: string): boolean {
	const trimmed = raw.trim();
	if (trimmed === '*') return true;
	if (trimmed.endsWith('/*')) return isSafeRelativeManifestPath(trimmed.slice(0, -2));
	return isSafeRelativeManifestPath(trimmed);
}

export const manifestExcludePatternSchema = z
	.string()
	.trim()
	.min(1)
	.max(255)
	.refine(isSafeExcludePattern, 'Exclude rule must be *, a page path, or a prefix/* pattern')
	.transform((value) => {
		const trimmed = value.trim();
		if (trimmed === '*') return '*';
		if (trimmed.endsWith('/*')) return `${normalizePagePath(trimmed.slice(0, -2))}/*`;
		return normalizePagePath(trimmed);
	});

const manifestExcludeRuleSchema = z.union([
	manifestExcludePatternSchema,
	z
		.object({
			path: manifestExcludePatternSchema,
			match: z.enum(['exact', 'prefix', 'subtree']).optional()
		})
		.strict()
]);

const manifestExcludeSchema = z.union([
	z.array(manifestExcludeRuleSchema).max(200),
	z
		.object({
			paths: z.array(manifestExcludeRuleSchema).max(200).optional().default([]),
			rules: z.array(manifestExcludeRuleSchema).max(200).optional().default([])
		})
		.strict()
]);

const manifestNavPageObjectSchema = z
	.object({
		path: manifestPagePathSchema.optional(),
		page: manifestPagePathSchema.optional(),
		title: z.string().trim().min(1).max(160).optional(),
		label: z.string().trim().min(1).max(160).optional(),
		icon: z.string().trim().max(16).optional()
	})
	.strict()
	.refine((item) => Boolean(item.path || item.page), 'Navigation page item requires path');

export const manifestNavPageSchema = z.union([manifestPagePathSchema, manifestNavPageObjectSchema]);

const manifestNavGroupSchema = z
	.object({
		group: z.string().trim().min(1).max(120).optional(),
		title: z.string().trim().min(1).max(120).optional(),
		label: z.string().trim().min(1).max(120).optional(),
		icon: z.string().trim().max(16).optional(),
		pages: z.array(manifestNavPageSchema).max(200).optional().default([]),
		items: z.array(manifestNavPageSchema).max(200).optional().default([])
	})
	.strict();

const manifestNavTabSchema = z
	.object({
		tab: z.string().trim().min(1).max(120).optional(),
		title: z.string().trim().min(1).max(120).optional(),
		label: z.string().trim().min(1).max(120).optional(),
		groups: z.array(manifestNavGroupSchema).max(100).optional().default([]),
		pages: z.array(manifestNavPageSchema).max(200).optional().default([])
	})
	.strict()
	.refine((tab) => Boolean(tab.tab || tab.title || tab.label), 'Navigation tab requires a title');

const manifestNavigationSchema = z
	.union([
		z
			.array(manifestNavGroupSchema)
			.max(100)
			.transform((groups) => ({
				groups,
				tabs: [] as z.infer<typeof manifestNavTabSchema>[]
			})),
		z
			.object({
				groups: z.array(manifestNavGroupSchema).max(100).optional().default([]),
				tabs: z.array(manifestNavTabSchema).max(50).optional().default([])
			})
			.strict()
	])
	.transform((nav) => ({ groups: nav.groups, tabs: nav.tabs ?? [] }));

const manifestVersionObjectSchema = z
	.object({
		id: z
			.string()
			.trim()
			.min(1)
			.max(64)
			.refine(isManifestVersionId, 'Version id must be a lowercase slug')
			.optional(),
		slug: z
			.string()
			.trim()
			.min(1)
			.max(64)
			.refine(isManifestVersionId, 'Version slug must be a lowercase slug')
			.optional(),
		label: z.string().trim().min(1).max(64).optional(),
		name: z.string().trim().min(1).max(64).optional(),
		version: z.string().trim().min(1).max(64).optional(),
		default: z.boolean().optional(),
		pathPrefix: z
			.string()
			.trim()
			.max(255)
			.refine(
				(value) => value === '' || isSafeRelativeManifestPath(value),
				'Version pathPrefix must be a safe page path'
			)
			.transform((value) => (value ? normalizePagePath(value) : ''))
			.optional()
	})
	.strict()
	.refine(
		(version) =>
			Boolean(version.id || version.slug || version.label || version.name || version.version),
		'Version entry requires an id or label'
	);

const manifestVersionStringSchema = z
	.string()
	.trim()
	.min(1)
	.max(64)
	.refine(isManifestVersionId, 'Version must be a lowercase slug');

const manifestVersionsSchema = z.preprocess((value) => {
	if (value && typeof value === 'object' && !Array.isArray(value)) {
		return Object.entries(value as Record<string, unknown>).map(([id, entry]) => {
			if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
				return { id, ...(entry as Record<string, unknown>) };
			}
			return { id, label: typeof entry === 'string' ? entry : id };
		});
	}
	return value;
}, z.array(z.union([manifestVersionStringSchema, manifestVersionObjectSchema])).max(50));

const manifestRedirectEntrySchema = z
	.object({
		from: manifestPagePathSchema.optional(),
		to: manifestPagePathSchema.optional(),
		source: manifestPagePathSchema.optional(),
		destination: manifestPagePathSchema.optional()
	})
	.strict()
	.refine(
		(entry) => Boolean((entry.from || entry.source) && (entry.to || entry.destination)),
		'Redirect requires from/to paths'
	)
	.transform((entry) => ({
		from: (entry.from ?? entry.source)!,
		to: (entry.to ?? entry.destination)!
	}));

const manifestRedirectsSchema = z.preprocess((value) => {
	if (value && typeof value === 'object' && !Array.isArray(value)) {
		return Object.entries(value as Record<string, unknown>).map(([from, to]) => ({ from, to }));
	}
	return value;
}, z.array(manifestRedirectEntrySchema).max(200));

const manifestColorsSchema = z
	.object({
		primary: docsHexColorSchema.optional(),
		accent: docsHexColorSchema.optional(),
		secondary: docsHexColorSchema.optional(),
		background: docsHexColorSchema.optional(),
		text: docsHexColorSchema.optional(),
		muted: docsHexColorSchema.optional()
	})
	.strict();

const manifestBrandingSchema = z
	.object({
		name: z.string().trim().min(1).max(120).optional(),
		logo: docsAssetUrlSchema.optional(),
		favicon: docsAssetUrlSchema.optional(),
		colors: manifestColorsSchema.optional(),
		theme: z.enum(['light', 'dark', 'system']).optional()
	})
	.strict();

const manifestThemeSchema = z
	.object({
		name: z.string().trim().min(1).max(120).optional(),
		logo: docsAssetUrlSchema.optional(),
		primary: docsHexColorSchema.optional(),
		accent: docsHexColorSchema.optional(),
		secondary: docsHexColorSchema.optional(),
		background: docsHexColorSchema.optional(),
		text: docsHexColorSchema.optional(),
		muted: docsHexColorSchema.optional(),
		mode: z.enum(['light', 'dark', 'system']).optional()
	})
	.strict();

const openApiContentSchema = z.union([
	z.string().max(1_000_000),
	z.record(z.string(), z.unknown()).refine((value) => {
		try {
			return JSON.stringify(value).length <= 1_000_000;
		} catch {
			return false;
		}
	}, 'OpenAPI inline document is too large')
]);

const openApiSourceSchema = z
	.object({
		title: z.string().trim().min(1).max(160).optional(),
		content: openApiContentSchema.optional(),
		spec: openApiContentSchema.optional()
	})
	.strict()
	.refine(
		(source) => source.content !== undefined || source.spec !== undefined,
		'OpenAPI source requires content'
	);

const openApiBaseUrlSchema = z
	.string()
	.trim()
	.max(500)
	.refine((value) => {
		try {
			const parsed = new URL(value);
			return (
				(parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
				!parsed.username &&
				!parsed.password
			);
		} catch {
			return false;
		}
	}, 'OpenAPI base URL must be an http(s) URL without credentials');

/**
 * Optional contextual page-menu configuration (E4.3.2). Every field is
 * optional and defaults to enabled so existing `docs.json` manifests keep
 * their behavior. Unknown keys are rejected by the enclosing strict schema.
 */
const manifestContextualActionsSchema = z
	.object({
		copyPage: z.boolean().optional(),
		viewMarkdown: z.boolean().optional(),
		openIn: z.boolean().optional(),
		copyMcpUrl: z.boolean().optional(),
		ide: z.boolean().optional()
	})
	.strict();

const manifestContextualSchema = z
	.object({
		enabled: z.boolean().optional(),
		actions: manifestContextualActionsSchema.optional()
	})
	.strict();

const openApiConfigSchema = z
	.object({
		sources: z
			.record(z.string().trim().min(1).max(80), openApiSourceSchema)
			.refine((sources) => Object.keys(sources).length <= 50, 'Too many OpenAPI sources')
			.optional(),
		source: z.string().trim().min(1).max(160).optional(),
		content: openApiContentSchema.optional(),
		spec: openApiContentSchema.optional(),
		page: manifestPagePathSchema.optional(),
		tryItOut: z.boolean().optional(),
		allowedBaseUrls: z.array(openApiBaseUrlSchema).max(20).optional()
	})
	.strict();

export const docsManifestSchema = z
	.object({
		name: z.string().trim().min(1).max(120).optional(),
		description: z.string().trim().max(500).optional(),
		branding: manifestBrandingSchema.optional(),
		theme: manifestThemeSchema.optional(),
		navigation: manifestNavigationSchema.optional(),
		versions: manifestVersionsSchema.optional(),
		redirects: manifestRedirectsSchema.optional(),
		exclude: manifestExcludeSchema.optional(),
		contextual: manifestContextualSchema.optional(),
		openapi: openApiConfigSchema.optional()
	})
	.strict()
	.superRefine((manifest, ctx) => {
		const addIssue = (path: Array<string | number>, message: string) => {
			ctx.addIssue({ code: 'custom', path, message });
		};
		const groupTitles = new Set<string>();
		const checkGroup = (
			group: {
				group?: string;
				title?: string;
				label?: string;
				pages?: Array<string | { path?: string; page?: string }>;
				items?: Array<string | { path?: string; page?: string }>;
			},
			path: Array<string | number>
		) => {
			const title = (group.title ?? group.group ?? group.label ?? 'Documentation')
				.trim()
				.toLowerCase();
			if (groupTitles.has(title)) addIssue(path, `Duplicate navigation group title: ${title}`);
			groupTitles.add(title);
			const seenPaths = new Set<string>();
			for (const ref of [...(group.pages ?? []), ...(group.items ?? [])]) {
				const refPath = typeof ref === 'string' ? ref : (ref.path ?? ref.page ?? '');
				if (!refPath) continue;
				if (seenPaths.has(refPath)) {
					addIssue(path, `Duplicate page path in navigation group: ${refPath}`);
				}
				seenPaths.add(refPath);
			}
		};
		const tabTitles = new Set<string>();
		const nav = manifest.navigation;
		if (nav) {
			nav.groups.forEach((group, index) => checkGroup(group, ['navigation', 'groups', index]));
			nav.tabs.forEach((tab, tabIndex) => {
				const tabTitle = (tab.tab ?? tab.title ?? tab.label ?? 'Documentation')
					.trim()
					.toLowerCase();
				if (tabTitles.has(tabTitle)) {
					addIssue(['navigation', 'tabs', tabIndex], `Duplicate navigation tab title: ${tabTitle}`);
				}
				tabTitles.add(tabTitle);
				tab.groups.forEach((group, groupIndex) =>
					checkGroup(group, ['navigation', 'tabs', tabIndex, 'groups', groupIndex])
				);
				const seenTabPaths = new Set<string>();
				for (const ref of tab.pages ?? []) {
					const refPath = typeof ref === 'string' ? ref : (ref.path ?? ref.page ?? '');
					if (!refPath) continue;
					if (seenTabPaths.has(refPath)) {
						addIssue(
							['navigation', 'tabs', tabIndex, 'pages'],
							`Duplicate page path in navigation tab: ${refPath}`
						);
					}
					seenTabPaths.add(refPath);
				}
			});
		}
		const versionIds = new Set<string>();
		for (const [index, version] of (manifest.versions ?? []).entries()) {
			const id =
				typeof version === 'string'
					? version
					: (version.id ??
						version.slug ??
						normalizeSegment(version.label ?? version.name ?? version.version ?? ''));
			if (!isManifestVersionId(id)) {
				addIssue(['versions', index], `Invalid version id: ${id || '(empty)'}`);
				continue;
			}
			if (versionIds.has(id)) addIssue(['versions', index], `Duplicate version id: ${id}`);
			versionIds.add(id);
		}
		const redirectMap = new Map<string, string>();
		for (const [index, redirect] of (manifest.redirects ?? []).entries()) {
			if (redirect.from === redirect.to) {
				addIssue(['redirects', index], 'Redirect from and to paths must differ');
			}
			if (redirectMap.has(redirect.from)) {
				addIssue(['redirects', index], `Duplicate redirect source: ${redirect.from}`);
			}
			redirectMap.set(redirect.from, redirect.to);
		}
		for (const [index, redirect] of (manifest.redirects ?? []).entries()) {
			const seen = new Set<string>([redirect.from]);
			let current = redirect.to;
			let hops = 0;
			while (current && hops <= redirectMap.size) {
				if (seen.has(current)) {
					addIssue(['redirects', index], `Redirect loop detected at ${current}`);
					break;
				}
				seen.add(current);
				const next = redirectMap.get(current);
				if (!next) break;
				current = next;
				hops += 1;
			}
		}
	});

export type DocsManifest = z.infer<typeof docsManifestSchema>;
export type DocsManifestBranding = {
	name: string;
	logo: string;
	favicon: string;
	colors: {
		primary: string;
		accent: string;
		background: string;
		text: string;
	};
	mode: 'light' | 'dark' | 'system';
};
export type DocsManifestNavGroup = {
	title: string;
	pages: Array<{ path: string; title?: string }>;
};
export type DocsManifestNavTab = {
	title: string;
	groups: DocsManifestNavGroup[];
	pages: Array<{ path: string; title?: string }>;
};
export type DocsManifestVersion = {
	id: string;
	label: string;
	isDefault: boolean;
	pathPrefix: string;
};
export type DocsManifestRedirect = { from: string; to: string };
export type DocsManifestExcludeRule = {
	path: string;
	match: 'exact' | 'prefix' | 'subtree';
};

/** Fully resolved contextual menu config with PRD defaults applied. */
export interface DocsManifestContextualConfig {
	enabled: boolean;
	actions: {
		copyPage: boolean;
		viewMarkdown: boolean;
		openIn: boolean;
		copyMcpUrl: boolean;
		ide: boolean;
	};
}

/** Resolve the optional `contextual` manifest block to explicit defaults (enabled). */
export function resolveManifestContextual(
	manifest: Pick<DocsManifest, 'contextual'> | null | undefined
): DocsManifestContextualConfig {
	const configured = manifest?.contextual;
	const actions = configured?.actions;
	return {
		enabled: configured?.enabled ?? true,
		actions: {
			copyPage: actions?.copyPage ?? true,
			viewMarkdown: actions?.viewMarkdown ?? true,
			openIn: actions?.openIn ?? true,
			copyMcpUrl: actions?.copyMcpUrl ?? true,
			ide: actions?.ide ?? true
		}
	};
}

function normalizeManifestPageRef(
	ref: string | { path?: string; page?: string; title?: string; label?: string }
): { path: string; title?: string } {
	if (typeof ref === 'string') return { path: ref };
	return {
		path: (ref.path ?? ref.page)!,
		title: ref.title ?? ref.label
	};
}

export function parseDocsManifest(
	input: unknown
): { success: true; data: DocsManifest } | { success: false; issues: string[] } {
	const parsed = docsManifestSchema.safeParse(input === undefined ? {} : input);
	if (parsed.success) return { success: true, data: parsed.data };
	return {
		success: false,
		issues: parsed.error.issues.map((issue) => {
			const where = issue.path.length ? `${issue.path.join('.')}: ` : '';
			return `${where}${issue.message}`;
		})
	};
}

export function requireDocsManifest(input: unknown): DocsManifest {
	const parsed = parseDocsManifest(input);
	if (!parsed.success) {
		throw new Error(`Invalid docs.json manifest: ${parsed.issues.join('; ')}`);
	}
	return parsed.data;
}

export function normalizeStoredDocsManifest(input: unknown): DocsManifest | null {
	if (!input || typeof input !== 'object' || Array.isArray(input)) {
		console.warn('[docs-manifest] Non-object stored docs manifest (fail-closed)');
		return null;
	}
	const parsed = parseDocsManifest(input);
	if (parsed.success) return parsed.data;
	console.warn(
		`[docs-manifest] Invalid stored docs manifest (fail-closed): ${parsed.issues.slice(0, 5).join('; ')}`
	);
	return null;
}

export function resolveManifestBranding(
	manifest: DocsManifest,
	fallbackName: string
): DocsManifestBranding {
	const colors = manifest.branding?.colors ?? {};
	const theme = manifest.theme ?? {};
	return {
		name: manifest.branding?.name ?? theme.name ?? manifest.name ?? fallbackName,
		logo: manifest.branding?.logo ?? theme.logo ?? '',
		favicon: manifest.branding?.favicon ?? '',
		colors: {
			primary: colors.primary ?? theme.primary ?? '#4f46e5',
			accent: colors.accent ?? theme.accent ?? '#0ea5e9',
			background: colors.background ?? theme.background ?? '#ffffff',
			text: colors.text ?? theme.text ?? '#0f172a'
		},
		mode: manifest.branding?.theme ?? theme.mode ?? 'system'
	};
}

export function getManifestNavGroups(manifest: DocsManifest): DocsManifestNavGroup[] {
	const nav = manifest.navigation;
	if (!nav) return [];
	const fromGroups = (
		groups: Array<{
			group?: string;
			title?: string;
			label?: string;
			pages?: Array<string | { path?: string; page?: string; title?: string; label?: string }>;
			items?: Array<string | { path?: string; page?: string; title?: string; label?: string }>;
		}>
	) =>
		groups.map((group) => ({
			title: group.title ?? group.group ?? group.label ?? 'Documentation',
			pages: [...(group.pages ?? []), ...(group.items ?? [])].map(normalizeManifestPageRef)
		}));
	const groups = fromGroups(nav.groups ?? []);
	for (const tab of nav.tabs ?? []) {
		if ((tab.groups ?? []).length > 0) groups.push(...fromGroups(tab.groups ?? []));
		if ((tab.pages ?? []).length > 0) {
			groups.push({
				title: tab.tab ?? tab.title ?? tab.label ?? 'Documentation',
				pages: (tab.pages ?? []).map(normalizeManifestPageRef)
			});
		}
	}
	return groups;
}

export function getManifestNavTabs(manifest: DocsManifest): DocsManifestNavTab[] {
	return (manifest.navigation?.tabs ?? []).map((tab) => ({
		title: tab.tab ?? tab.title ?? tab.label ?? 'Documentation',
		groups: (tab.groups ?? []).map((group) => ({
			title: group.title ?? group.group ?? group.label ?? 'Documentation',
			pages: [...(group.pages ?? []), ...(group.items ?? [])].map(normalizeManifestPageRef)
		})),
		pages: (tab.pages ?? []).map(normalizeManifestPageRef)
	}));
}

export function getManifestVersions(manifest: DocsManifest): DocsManifestVersion[] {
	const versions = manifest.versions ?? [];
	const seen = new Set<string>();
	const normalized: DocsManifestVersion[] = [];
	const hasExplicitDefault = versions.some(
		(entry) => typeof entry !== 'string' && Boolean(entry.default)
	);
	for (const raw of versions) {
		if (typeof raw === 'string') {
			const id = raw;
			if (!isManifestVersionId(id) || seen.has(id)) continue;
			seen.add(id);
			normalized.push({
				id,
				label: raw,
				isDefault: !hasExplicitDefault && normalized.length === 0,
				pathPrefix: ''
			});
			continue;
		}
		const id =
			raw.id ?? raw.slug ?? normalizeSegment(raw.label ?? raw.name ?? raw.version ?? '');
		if (!isManifestVersionId(id) || seen.has(id)) continue;
		seen.add(id);
		normalized.push({
			id,
			label: raw.label ?? raw.name ?? raw.version ?? id,
			isDefault: Boolean(raw.default) || (!hasExplicitDefault && normalized.length === 0),
			pathPrefix: raw.pathPrefix ?? ''
		});
	}
	return normalized;
}

export function getManifestRedirects(manifest: DocsManifest): DocsManifestRedirect[] {
	return (manifest.redirects ?? []).map((redirect) => ({ from: redirect.from, to: redirect.to }));
}

export function findManifestRedirect(manifest: DocsManifest, pagePath: string): string | null {
	const normalized = normalizePagePath(pagePath);
	const match = getManifestRedirects(manifest).find((redirect) => redirect.from === normalized);
	return match ? match.to : null;
}

export function getManifestExcludeRules(manifest: DocsManifest): DocsManifestExcludeRule[] {
	if (!manifest.exclude) return [];
	const entries = Array.isArray(manifest.exclude)
		? manifest.exclude
		: [...(manifest.exclude.paths ?? []), ...(manifest.exclude.rules ?? [])];
	return entries.map((entry) => {
		if (typeof entry === 'string') {
			if (entry === '*') return { path: '*', match: 'prefix' as const };
			if (entry.endsWith('/*')) return { path: entry.slice(0, -2), match: 'subtree' as const };
			return { path: entry, match: 'exact' as const };
		}
		const isWildcard = entry.path.endsWith('/*');
		const path = isWildcard ? entry.path.slice(0, -2) : entry.path;
		return {
			path,
			match: entry.match ?? (isWildcard ? 'subtree' : 'exact')
		};
	});
}

export function isManifestPathExcluded(manifest: DocsManifest, pagePath: string): boolean {
	const normalized = normalizePagePath(pagePath);
	for (const rule of getManifestExcludeRules(manifest)) {
		if (rule.path === '*') return true;
		if (rule.match === 'exact' && normalized === rule.path) return true;
		if (rule.match === 'prefix' && normalized.startsWith(rule.path)) return true;
		if (
			rule.match === 'subtree' &&
			(normalized === rule.path || normalized.startsWith(`${rule.path}/`))
		) {
			return true;
		}
	}
	return false;
}

const VERSION_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isManifestVersionId(value: string): boolean {
	const trimmed = value.trim();
	return trimmed.length > 0 && trimmed.length <= 64 && VERSION_SLUG_RE.test(trimmed);
}
