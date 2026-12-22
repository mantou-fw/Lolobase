import type { RequestHandler } from '@sveltejs/kit';
import {
	PUBLIC_DOCS_CACHE_CONTROL,
	getPublicSiteOrigin
} from '#lib/server/services/public-docs.service.js';

const DISALLOW = [
	'/_edit',
	'/_reviews',
	'/_kanban',
	'/_notes',
	'/_rbac',
	'/_tokens',
	'/_settings',
	'/_auth',
	'/_search',
	'/_tags',
	'/_graph',
	'/_draw',
	'/_history',
	'/_workspaces',
	'/_new',
	'/_assets',
	'/_mcp',
	'/_api/backup',
	'/_api/openapi/'
];

export const GET: RequestHandler = async ({ url }) => {
	const base = getPublicSiteOrigin(url.origin);
	const lines = [
		'User-agent: *',
		'Allow: /w/',
		'Allow: /_api/assets/',
		'Allow: /_api/diagrams/',
		...DISALLOW.map((path) => `Disallow: ${path}`),
		`Sitemap: ${base}/sitemap.xml`,
		''
	];
	return new Response(lines.join('\n'), {
		status: 200,
		headers: {
			'Content-Type': 'text/plain; charset=utf-8',
			'Cache-Control': PUBLIC_DOCS_CACHE_CONTROL,
			'X-Content-Type-Options': 'nosniff'
		}
	});
};
