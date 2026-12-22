import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { parse as parseYaml } from 'yaml';
import { sanitizeRenderedHtml } from '../security/sanitizer.js';

export interface OpenApiSchemaNode {
	type: string;
	format?: string;
	description?: string;
	enum?: unknown[];
	nullable?: boolean;
	circular?: boolean;
	properties?: Array<{ name: string; required: boolean; schema: OpenApiSchemaNode }>;
	items?: OpenApiSchemaNode;
}

export interface OpenApiParameter {
	name: string;
	in: string;
	required: boolean;
	description: string;
	schema: OpenApiSchemaNode;
}

export interface OpenApiResponse {
	status: string;
	description: string;
	schema?: OpenApiSchemaNode;
}

export interface OpenApiOperation {
	method: string;
	path: string;
	operationId: string;
	summary: string;
	description: string;
	tags: string[];
	deprecated: boolean;
	parameters: OpenApiParameter[];
	requestBody?: { required: boolean; contentType: string; schema: OpenApiSchemaNode };
	responses: OpenApiResponse[];
	servers: string[];
}

export interface OpenApiDocumentSummary {
	openapi: string;
	title: string;
	version: string;
	description: string;
	servers: string[];
	tags: Array<{ name: string; description: string }>;
	operations: OpenApiOperation[];
	schemas: Array<{ name: string; schema: OpenApiSchemaNode }>;
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asString(value: unknown, fallback = ''): string {
	return typeof value === 'string' ? value : fallback;
}

function asBoolean(value: unknown, fallback = false): boolean {
	return typeof value === 'boolean' ? value : fallback;
}

function escapeHtml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

function resolveJsonPointer(doc: JsonObject, ref: string): unknown {
	if (!ref.startsWith('#/')) return undefined;
	const segments = ref
		.slice(2)
		.split('/')
		.map((segment) => segment.replace(/~1/g, '/').replace(/~0/g, '~'));
	let current: unknown = doc;
	for (const segment of segments) {
		if (!isObject(current) && !Array.isArray(current)) return undefined;
		current = (current as Record<string, unknown>)[segment];
	}
	return current;
}

function resolveObject(doc: JsonObject, value: unknown, seen = new Set<string>()): JsonObject {
	if (!isObject(value)) return {};
	const ref = typeof value.$ref === 'string' ? value.$ref : '';
	if (ref) {
		if (seen.has(ref)) return {};
		const target = resolveJsonPointer(doc, ref);
		if (!isObject(target)) return {};
		const nextSeen = new Set(seen);
		nextSeen.add(ref);
		return { ...resolveObject(doc, target, nextSeen), ...value };
	}
	return value;
}

function parseOpenApiInput(input: string | JsonObject): JsonObject {
	let parsed: unknown = input;
	if (typeof input === 'string') {
		const trimmed = input.trim();
		if (!trimmed) throw new Error('OpenAPI document is empty');
		try {
			parsed = JSON.parse(trimmed);
		} catch {
			try {
				parsed = parseYaml(trimmed);
			} catch (error) {
				throw new Error(
					`Invalid OpenAPI JSON/YAML: ${error instanceof Error ? error.message : 'parse failed'}`
				);
			}
		}
	}
	if (!isObject(parsed)) throw new Error('OpenAPI document must be a JSON/YAML object');
	const version = asString(parsed.openapi);
	if (!version.startsWith('3.')) {
		throw new Error('Only OpenAPI 3.x documents are supported');
	}
	if (!isObject(parsed.info)) throw new Error('OpenAPI document requires an info object');
	if (!isObject(parsed.paths)) throw new Error('OpenAPI document requires a paths object');
	return parsed;
}

function schemaType(raw: unknown): string {
	if (Array.isArray(raw)) {
		const values = raw.filter((item): item is string => typeof item === 'string');
		return values.length > 0 ? values.join(' | ') : 'any';
	}
	return typeof raw === 'string' && raw ? raw : 'any';
}

export function buildOpenApiSchemaNode(
	doc: JsonObject,
	raw: unknown,
	options: { depth?: number; refStack?: string[] } = {}
): OpenApiSchemaNode {
	const depth = options.depth ?? 0;
	const refStack = options.refStack ?? [];
	if (depth > 8) return { type: 'object', description: 'Max schema depth reached' };
	if (!isObject(raw)) return { type: schemaType(raw) };

	const ref = typeof raw.$ref === 'string' ? raw.$ref : '';
	if (ref) {
		if (refStack.includes(ref) || refStack.length > 12) {
			return { type: 'object', circular: true, description: `Recursive reference ${ref}` };
		}
		const target = resolveJsonPointer(doc, ref);
		if (!isObject(target)) return { type: 'object', description: `Unresolved reference ${ref}` };
		const resolved = buildOpenApiSchemaNode(doc, target, {
			depth: depth + 1,
			refStack: [...refStack, ref]
		});
		if (typeof raw.description === 'string' && !resolved.description) {
			resolved.description = raw.description;
		}
		return resolved;
	}

	const node: OpenApiSchemaNode = {
		type: schemaType(raw.type ?? (raw.properties ? 'object' : raw.items ? 'array' : undefined))
	};
	if (typeof raw.format === 'string') node.format = raw.format;
	if (typeof raw.description === 'string') node.description = raw.description;
	if (Array.isArray(raw.enum)) node.enum = raw.enum;
	if (raw.nullable === true) node.nullable = true;

	if (isObject(raw.properties)) {
		const required = new Set(
			Array.isArray(raw.required)
				? raw.required.filter((item): item is string => typeof item === 'string')
				: []
		);
		node.properties = Object.entries(raw.properties).map(([name, propertySchema]) => ({
			name,
			required: required.has(name),
			schema: buildOpenApiSchemaNode(doc, propertySchema, {
				depth: depth + 1,
				refStack
			})
		}));
	}
	if (raw.items !== undefined) {
		node.items = buildOpenApiSchemaNode(doc, raw.items, { depth: depth + 1, refStack });
	}
	if (Array.isArray(raw.allOf)) {
		const merged: Array<{ name: string; required: boolean; schema: OpenApiSchemaNode }> = [];
		for (const item of raw.allOf) {
			const part = buildOpenApiSchemaNode(doc, item, { depth: depth + 1, refStack });
			if (part.properties) merged.push(...part.properties);
		}
		if (merged.length > 0) {
			node.type = 'object';
			node.properties = [...(node.properties ?? []), ...merged];
		}
	}
	return node;
}

function firstContentSchema(doc: JsonObject, content: unknown): { contentType: string; schema: OpenApiSchemaNode } | null {
	if (!isObject(content)) return null;
	const entries = Object.entries(content);
	if (entries.length === 0) return null;
	const preferred =
		entries.find(([type]) => type.includes('json')) ?? entries[0]!;
	const media = isObject(preferred[1]) ? preferred[1] : {};
	return {
		contentType: preferred[0],
		schema: buildOpenApiSchemaNode(doc, media.schema)
	};
}

export function parseOpenApiDocument(input: string | JsonObject): OpenApiDocumentSummary {
	const doc = parseOpenApiInput(input);
	const info = resolveObject(doc, doc.info);
	const servers = Array.isArray(doc.servers)
		? doc.servers
				.map((server) => (isObject(server) ? asString(server.url) : ''))
				.filter(Boolean)
		: [];
	const tags = Array.isArray(doc.tags)
		? doc.tags.map((tag) => {
				const item = isObject(tag) ? tag : {};
				return { name: asString(item.name), description: asString(item.description) };
			})
		: [];

	const paths = resolveObject(doc, doc.paths);
	const operations: OpenApiOperation[] = [];
	const methods = ['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'trace'] as const;
	for (const [path, rawPathItem] of Object.entries(paths)) {
		const pathItem = resolveObject(doc, rawPathItem);
		const pathParams = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];
		for (const method of methods) {
			const rawOperation = pathItem[method];
			if (!isObject(rawOperation)) continue;
			const operation = resolveObject(doc, rawOperation);
			const rawParams = [
				...pathParams,
				...(Array.isArray(operation.parameters) ? operation.parameters : [])
			];
			const parameters: OpenApiParameter[] = rawParams
				.map((rawParam) => {
					const param = resolveObject(doc, rawParam);
					return {
						name: asString(param.name),
						in: asString(param.in, 'query'),
						required: asBoolean(param.required),
						description: asString(param.description),
						schema: buildOpenApiSchemaNode(doc, param.schema)
					};
				})
				.filter((param) => param.name);
			const requestContent = firstContentSchema(
				doc,
				isObject(operation.requestBody)
					? resolveObject(doc, operation.requestBody).content
					: undefined
			);
			const rawResponses = isObject(operation.responses)
				? resolveObject(doc, operation.responses)
				: {};
			const responses: OpenApiResponse[] = Object.entries(rawResponses).map(
				([status, rawResponse]) => {
					const response = resolveObject(doc, rawResponse);
					const content = firstContentSchema(doc, response.content);
					return {
						status,
						description: asString(response.description),
						...(content ? { schema: content.schema } : {})
					};
				}
			);
			const operationServers = Array.isArray(operation.servers)
				? operation.servers
						.map((server) => (isObject(server) ? asString(server.url) : ''))
						.filter(Boolean)
				: [];
			operations.push({
				method: method.toUpperCase(),
				path,
				operationId:
					asString(operation.operationId) ||
					`${method}_${path.replace(/[^A-Za-z0-9]+/g, '_')}`,
				summary: asString(operation.summary) || asString(operation.operationId) || path,
				description: asString(operation.description),
				tags: Array.isArray(operation.tags)
					? operation.tags.filter((tag): tag is string => typeof tag === 'string')
					: [],
				deprecated: asBoolean(operation.deprecated),
				parameters,
				...(requestContent
					? {
							requestBody: {
								required: isObject(operation.requestBody)
									? asBoolean(resolveObject(doc, operation.requestBody).required)
									: false,
								contentType: requestContent.contentType,
								schema: requestContent.schema
							}
						}
					: {}),
				responses,
				servers: operationServers
			});
		}
	}

	const schemas: Array<{ name: string; schema: OpenApiSchemaNode }> = [];
	const rawSchemas = isObject(doc.components) ? resolveObject(doc, doc.components).schemas : undefined;
	if (isObject(rawSchemas)) {
		for (const [name, schema] of Object.entries(rawSchemas)) {
			schemas.push({ name, schema: buildOpenApiSchemaNode(doc, schema) });
		}
	}

	return {
		openapi: asString(doc.openapi, '3.0.0'),
		title: asString(info.title, 'API Documentation'),
		version: asString(info.version, '1.0.0'),
		description: asString(info.description),
		servers,
		tags,
		operations,
		schemas
	};
}

function sampleValueForSchema(
	doc: JsonObject,
	raw: unknown,
	depth = 0,
	seenRefs: Set<string> = new Set()
): unknown {
	if (depth > 6) return null;
	if (!isObject(raw)) {
		if (typeof raw === 'string') return raw;
		return 'sample';
	}
	if (typeof raw.example !== 'undefined') return raw.example;
	if (typeof raw.default !== 'undefined') return raw.default;
	if (Array.isArray(raw.enum) && raw.enum.length > 0) return raw.enum[0];
	const ref = typeof raw.$ref === 'string' ? raw.$ref : '';
	if (ref) {
		if (seenRefs.has(ref)) return null;
		const target = resolveJsonPointer(doc, ref);
		if (!isObject(target)) return 'sample';
		const next = new Set(seenRefs);
		next.add(ref);
		return sampleValueForSchema(doc, target, depth + 1, next);
	}
	const type = schemaType(raw.type);
	if (type.includes('integer')) return 1;
	if (type.includes('number')) return 1.5;
	if (type.includes('boolean')) return true;
	if (type.includes('array')) return [sampleValueForSchema(doc, raw.items, depth + 1, seenRefs)];
	if (type.includes('object') || isObject(raw.properties)) {
		const out: Record<string, unknown> = {};
		if (isObject(raw.properties)) {
			const required = new Set(
				Array.isArray(raw.required)
					? raw.required.filter((item): item is string => typeof item === 'string')
					: []
			);
			const entries = Object.entries(raw.properties);
			const chosen = entries.filter(([name]) => required.has(name));
			for (const [name, schema] of chosen.length > 0 ? chosen : entries.slice(0, 3)) {
				out[name] = sampleValueForSchema(doc, schema, depth + 1, seenRefs);
			}
		}
		return out;
	}
	if (asString(raw.format) === 'date-time') return new Date(0).toISOString();
	if (asString(raw.format) === 'email') return 'user@example.com';
	if (asString(raw.format) === 'uuid') return '00000000-0000-4000-8000-000000000000';
	return 'sample';
}

function resolvePathParameters(doc: JsonObject, path: string, operation: OpenApiOperation): string {
	let resolvedPath = path;
	for (const param of operation.parameters) {
		if (param.in !== 'path') continue;
		const rawParam = param as OpenApiParameter & { _raw?: unknown };
		const sample =
			rawParam.schema.type.includes('integer') || rawParam.schema.type.includes('number')
				? '1'
				: param.name;
		resolvedPath = resolvedPath.replace(`{${param.name}}`, encodeURIComponent(sample));
	}
	return resolvedPath;
}

function buildExampleRequest(
	doc: JsonObject,
	serverUrl: string,
	operation: OpenApiOperation
): {
	method: string;
	url: string;
	headers: Record<string, string>;
	body: unknown;
} {
	const base = serverUrl.replace(/\/+$/, '');
	const resolvedPath = resolvePathParameters(doc, operation.path, operation);
	let url = `${base}${resolvedPath.startsWith('/') ? resolvedPath : `/${resolvedPath}`}`;
	const query = operation.parameters
		.filter((param) => param.in === 'query')
		.map((param) => {
			const value =
				param.schema.type.includes('integer') || param.schema.type.includes('number')
					? '1'
					: param.schema.enum?.[0] ?? 'sample';
			return `${encodeURIComponent(param.name)}=${encodeURIComponent(String(value))}`;
		});
	if (query.length > 0) url += `?${query.join('&')}`;
	const headers: Record<string, string> = {};
	for (const param of operation.parameters) {
		if (param.in === 'header') headers[param.name] = 'sample';
	}
	let body: unknown = undefined;
	if (operation.requestBody) {
		headers['Content-Type'] = operation.requestBody.contentType;
		// Regenerate from raw request body schema when possible through summary schema tree.
		body = sampleValueForSchema(doc, schemaNodeToRaw(operation.requestBody.schema));
	}
	return { method: operation.method, url, headers, body };
}

function schemaNodeToRaw(schema: OpenApiSchemaNode): JsonObject {
	const out: JsonObject = { type: schema.type };
	if (schema.format) out.format = schema.format;
	if (schema.enum) out.enum = schema.enum;
	if (schema.items) out.items = schemaNodeToRaw(schema.items);
	if (schema.properties) {
		out.properties = Object.fromEntries(
			schema.properties.map((property) => [property.name, schemaNodeToRaw(property.schema)])
		);
		out.required = schema.properties.filter((property) => property.required).map((property) => property.name);
	}
	return out;
}

export function buildOpenApiCodeExamples(
	doc: JsonObject,
	operation: OpenApiOperation,
	summary: OpenApiDocumentSummary
): { curl: string; javascript: string; python: string } {
	const server =
		operation.servers[0] ??
		summary.servers[0] ??
		'https://api.example.com';
	const example = buildExampleRequest(doc, server, operation);
	const bodyJson =
		example.body !== undefined ? JSON.stringify(example.body, null, 2) : undefined;
	const curlParts = [`curl -X ${example.method} '${example.url.replace(/'/g, `'\\''`)}'`];
	for (const [key, value] of Object.entries(example.headers)) {
		curlParts.push(`  -H '${key}: ${value.replace(/'/g, `'\\''`)}'`);
	}
	if (bodyJson !== undefined) {
		curlParts.push(`  -d '${bodyJson.replace(/'/g, `'\\''`)}'`);
	}
	const headersJs = Object.keys(example.headers).length
		? `,\n  headers: ${JSON.stringify(example.headers, null, 2).replace(/\n/g, '\n  ')}`
		: '';
	const bodyJs = bodyJson !== undefined ? `,\n  body: JSON.stringify(${bodyJson.replace(/\n/g, '\n  ')})` : '';
	const javascript = `const response = await fetch(${JSON.stringify(example.url)}, {\n  method: ${JSON.stringify(example.method)}${headersJs}${bodyJs}\n});\nconst data = await response.json();`;
	const headersPy = Object.keys(example.headers).length
		? `, headers=${JSON.stringify(example.headers)}`
		: '';
	const jsonPy = bodyJson !== undefined ? `, json=${JSON.stringify(example.body)}` : '';
	const python = `import requests\n\nresponse = requests.request(\n    "${example.method}",\n    "${example.url}"${headersPy}${jsonPy}\n)\nprint(response.json())`;
	return { curl: curlParts.join(' \\\n'), javascript, python };
}

function renderSchemaTree(node: OpenApiSchemaNode, depth = 0): string {
	const typeLabel = `${node.type}${node.format ? ` (${node.format})` : ''}${node.circular ? ' [recursive]' : ''}`;
	const description = node.description ? ` - ${escapeHtml(node.description)}` : '';
	const enumText =
		node.enum && node.enum.length > 0
			? ` <span class="openapi-enum">enum: ${escapeHtml(node.enum.map(String).join(', '))}</span>`
			: '';
	const properties =
		node.properties && node.properties.length > 0
			? `<table class="openapi-schema-table"><thead><tr><th>Property</th><th>Type</th><th>Required</th><th>Description</th></tr></thead><tbody>${node.properties
					.map(
						(property) =>
							`<tr><td><code>${escapeHtml(property.name)}</code></td><td>${escapeHtml(property.schema.type)}${property.schema.format ? ` (${escapeHtml(property.schema.format)})` : ''}${property.schema.circular ? ' [recursive]' : ''}</td><td>${property.required ? 'yes' : 'no'}</td><td>${escapeHtml(property.schema.description ?? '')}${
								property.schema.properties
									? `<details class="openapi-nested"><summary>Nested schema</summary>${renderSchemaTree(property.schema, depth + 1)}</details>`
									: ''
							}</td></tr>`
					)
					.join('')}</tbody></table>`
			: node.items
				? `<div class="openapi-items">items: ${renderSchemaTree(node.items, depth + 1)}</div>`
				: '';
	return `<div class="openapi-schema"><span class="openapi-type">${escapeHtml(typeLabel)}</span>${enumText}${description}${properties}</div>`;
}

export function renderOpenApiDocumentHtml(summary: OpenApiDocumentSummary, doc?: JsonObject): string {
	const groups = new Map<string, OpenApiOperation[]>();
	for (const operation of summary.operations) {
		const tag = operation.tags[0] || 'Endpoints';
		const list = groups.get(tag) ?? [];
		list.push(operation);
		groups.set(tag, list);
	}
	const parts: string[] = [];
	parts.push('<div class="openapi-document">');
	parts.push(`<h2>${escapeHtml(summary.title)} <span class="openapi-version">${escapeHtml(summary.version)}</span></h2>`);
	if (summary.description) parts.push(`<p class="openapi-description">${escapeHtml(summary.description)}</p>`);
	if (summary.servers.length > 0) {
		parts.push(
			`<div class="openapi-servers"><strong>Servers:</strong> ${summary.servers
				.map((server) => `<code>${escapeHtml(server)}</code>`)
				.join(' ')}</div>`
		);
	}
	for (const [tag, operations] of groups) {
		parts.push(`<div class="openapi-group"><h3>${escapeHtml(tag)}</h3>`);
		for (const operation of operations) {
			const codeExamples = doc
				? buildOpenApiCodeExamples(doc, operation, summary)
				: null;
			const paramsTable =
				operation.parameters.length > 0
					? `<h4>Parameters</h4><table class="openapi-params"><thead><tr><th>Name</th><th>In</th><th>Type</th><th>Required</th><th>Description</th></tr></thead><tbody>${operation.parameters
							.map(
								(param) =>
									`<tr><td><code>${escapeHtml(param.name)}</code></td><td>${escapeHtml(param.in)}</td><td>${escapeHtml(param.schema.type)}${param.schema.format ? ` (${escapeHtml(param.schema.format)})` : ''}</td><td>${param.required ? 'yes' : 'no'}</td><td>${escapeHtml(param.description)}</td></tr>`
							)
							.join('')}</tbody></table>`
					: '';
			const requestBody = operation.requestBody
				? `<h4>Request Body (<code>${escapeHtml(operation.requestBody.contentType)}</code>)</h4>${renderSchemaTree(operation.requestBody.schema)}`
				: '';
			const responses =
				operation.responses.length > 0
					? `<h4>Responses</h4><div class="openapi-responses">${operation.responses
							.map(
								(response) =>
									`<div class="openapi-response"><span class="openapi-status"><code>${escapeHtml(response.status)}</code></span> ${escapeHtml(response.description)}${response.schema ? renderSchemaTree(response.schema) : ''}</div>`
							)
							.join('')}</div>`
					: '';
			const examples = codeExamples
				? `<div class="openapi-examples"><h4>Code Examples</h4><div class="openapi-example"><div class="openapi-example-label">cURL</div><pre><code>${escapeHtml(codeExamples.curl)}</code></pre></div><div class="openapi-example"><div class="openapi-example-label">JavaScript</div><pre><code>${escapeHtml(codeExamples.javascript)}</code></pre></div><div class="openapi-example"><div class="openapi-example-label">Python</div><pre><code>${escapeHtml(codeExamples.python)}</code></pre></div></div>`
				: '';
			parts.push(
				`<div class="openapi-operation" id="operation-${escapeHtml(operation.operationId)}"><div class="openapi-operation-header"><span class="openapi-method">${escapeHtml(operation.method)}</span> <code class="openapi-path">${escapeHtml(operation.path)}</code></div><p class="openapi-summary">${escapeHtml(operation.summary)}</p>${operation.description ? `<p class="openapi-operation-description">${escapeHtml(operation.description)}</p>` : ''}${paramsTable}${requestBody}${responses}${examples}</div>`
			);
		}
		parts.push('</div>');
	}
	if (summary.schemas.length > 0) {
		parts.push('<div class="openapi-group"><h3>Schemas</h3>');
		for (const schema of summary.schemas) {
			parts.push(`<div class="openapi-schema-entry"><h4>${escapeHtml(schema.name)}</h4>${renderSchemaTree(schema.schema)}</div>`);
		}
		parts.push('</div>');
	}
	parts.push('</div>');
	return sanitizeRenderedHtml(parts.join(''));
}

export function parseAndRenderOpenApiDocument(input: string | JsonObject): {
	summary: OpenApiDocumentSummary;
	html: string;
} {
	const doc = parseOpenApiInput(input);
	const summary = parseOpenApiDocument(doc);
	return { summary, html: renderOpenApiDocumentHtml(summary, doc) };
}

export function isPrivateOrReservedAddress(address: string): boolean {
	const trimmed = address.trim().toLowerCase();
	if (!trimmed) return true;
	if (isIP(trimmed) === 4) {
		const parts = trimmed.split('.').map(Number);
		if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
			return true;
		}
		const [a, b] = parts as [number, number, number, number];
		if (a === 0 || a === 10 || a === 127) return true;
		if (a === 169 && b === 254) return true;
		if (a === 172 && b >= 16 && b <= 31) return true;
		if (a === 192 && b === 168) return true;
		if (a === 100 && b >= 64 && b <= 127) return true;
		if (a === 198 && (b === 18 || b === 19)) return true;
		if (a >= 224) return true;
		return false;
	}
	if (isIP(trimmed) === 6) {
		const normalized = trimmed.replace(/^\[|\]$/g, '');
		if (normalized === '::' || normalized === '::1') return true;
		if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
		if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) return true;
		if (normalized.startsWith('ff')) return true;
		if (normalized.startsWith('::ffff:')) {
			return isPrivateOrReservedAddress(normalized.slice('::ffff:'.length));
		}
		return false;
	}
	return false;
}

function isBlockedHostname(hostname: string): boolean {
	const lower = hostname.trim().toLowerCase().replace(/\.$/, '');
	if (!lower) return true;
	if (
		lower === 'localhost' ||
		lower.endsWith('.localhost') ||
		lower.endsWith('.local') ||
		lower.endsWith('.internal') ||
		lower === 'metadata.google.internal'
	) {
		return true;
	}
	if (!lower.includes('.') && !isIP(lower)) return true;
	return false;
}

export function isUrlAllowedByBase(target: URL, baseUrl: string): boolean {
	let base: URL;
	try {
		base = new URL(baseUrl);
	} catch {
		return false;
	}
	if (base.protocol !== 'http:' && base.protocol !== 'https:') return false;
	if (target.protocol !== 'http:' && target.protocol !== 'https:') return false;
	if (target.username || target.password) return false;
	if (target.origin !== base.origin) return false;
	const basePath = base.pathname.replace(/\/+$/, '');
	if (!basePath) return true;
	return target.pathname === basePath || target.pathname.startsWith(`${basePath}/`);
}

export function validateOpenApiTryItOutTarget(
	targetUrl: string,
	allowedBaseUrls: string[]
): { ok: true; url: URL } | { ok: false; reason: string } {
	let url: URL;
	try {
		url = new URL(targetUrl);
	} catch {
		return { ok: false, reason: 'Invalid URL' };
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') {
		return { ok: false, reason: 'Only http/https URLs are allowed' };
	}
	if (url.username || url.password) {
		return { ok: false, reason: 'URLs with credentials are not allowed' };
	}
	if (url.hash) {
		return { ok: false, reason: 'URL fragments are not allowed for requests' };
	}
	const hostname = url.hostname.replace(/^\[|\]$/g, '');
	if (isBlockedHostname(hostname) || isPrivateOrReservedAddress(hostname)) {
		return { ok: false, reason: 'Target host is local/private/reserved' };
	}
	if (!allowedBaseUrls.some((base) => isUrlAllowedByBase(url, base))) {
		return { ok: false, reason: 'Target URL is not in the configured allowlist' };
	}
	return { ok: true, url };
}

export async function assertSafeOpenApiTarget(
	targetUrl: string,
	allowedBaseUrls: string[],
	resolveHost: (hostname: string) => Promise<string[]> = async (hostname) => {
		const results = await lookup(hostname, { all: true, verbatim: true });
		return results.map((item) => item.address);
	}
): Promise<{ ok: true; url: URL } | { ok: false; reason: string }> {
	const preliminary = validateOpenApiTryItOutTarget(targetUrl, allowedBaseUrls);
	if (!preliminary.ok) return preliminary;
	const hostname = preliminary.url.hostname.replace(/^\[|\]$/g, '');
	if (isIP(hostname)) return preliminary;
	try {
		const addresses = await resolveHost(hostname);
		if (addresses.length === 0) return { ok: false, reason: 'Host did not resolve' };
		if (addresses.some((address) => isPrivateOrReservedAddress(address))) {
			return { ok: false, reason: 'Resolved host maps to a private or reserved address' };
		}
	} catch {
		return { ok: false, reason: 'Host resolution failed' };
	}
	return preliminary;
}
