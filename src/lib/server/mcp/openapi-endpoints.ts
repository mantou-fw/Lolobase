import type { DocsManifest } from '../../domain/docs/docs-manifest.js';
import { parseOpenApiDocument } from '../services/openapi.service.js';

/** Minimal agent-facing OpenAPI operation shape returned by MCP tools. */
export interface McpApiEndpoint {
	method: string;
	path: string;
	description: string;
	auth: string;
}

export interface OpenApiPageReference {
	path: string;
	openapi?: string | null;
}

/**
 * Collects OpenAPI operations from a docs manifest, restricted to the given
 * exposed public page paths. The manifest's inline `openapi` document (or
 * `source` entry) is only parsed when its owning page is public; per-page
 * frontmatter `openapi` references from non-exposed pages are never read.
 */
export function collectOpenApiEndpointsFromManifest(input: {
	manifest: DocsManifest;
	publicPages: ReadonlyArray<OpenApiPageReference>;
}): McpApiEndpoint[] {
	const openapi = input.manifest.openapi;
	if (!openapi) return [];
	const publicPaths = new Set(input.publicPages.map((page) => page.path));
	const direct = openapi.content ?? openapi.spec;
	const directIsPublic = !openapi.page || publicPaths.has(openapi.page);
	const inputs: Array<string | Record<string, unknown>> = [];
	const addedInputs = new Set<string>();
	const addInput = (source: string | Record<string, unknown>) => {
		const key = typeof source === 'string' ? source : JSON.stringify(source);
		if (addedInputs.has(key)) return;
		addedInputs.add(key);
		inputs.push(source);
	};
	let directAdded = false;
	const addDirect = () => {
		if (!directIsPublic || direct === undefined || directAdded) return;
		directAdded = true;
		addInput(direct);
	};
	for (const page of input.publicPages) {
		const ref = page.openapi?.trim();
		if (!ref) {
			addDirect();
			continue;
		}
		if (openapi.sources && Object.hasOwn(openapi.sources, ref)) {
			const source = openapi.sources[ref];
			const content = source?.content ?? source?.spec;
			if (content !== undefined) addInput(content);
		} else if (openapi.source === ref || !openapi.source) {
			addDirect();
		} else if (ref.startsWith('{') || ref.includes('\n') || ref.startsWith('openapi:')) {
			addInput(ref);
		}
	}

	const endpoints: McpApiEndpoint[] = [];
	const seen = new Set<string>();
	for (const source of inputs) {
		let summary: ReturnType<typeof parseOpenApiDocument>;
		try {
			summary = parseOpenApiDocument(source);
		} catch {
			// A malformed spec must not break endpoint discovery.
			continue;
		}
		for (const operation of summary.operations) {
			const key = `${operation.method} ${operation.path}`;
			if (seen.has(key)) continue;
			seen.add(key);
			endpoints.push({
				method: operation.method,
				path: operation.path,
				description: operation.summary || operation.description || 'OpenAPI operation',
				auth: operation.auth ?? 'none'
			});
		}
	}
	return endpoints;
}
