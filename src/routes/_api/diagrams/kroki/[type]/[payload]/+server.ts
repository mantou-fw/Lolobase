import { assertPermission } from '#lib/server/security/auth-guard.js';
import { fetchKrokiSvg } from '#lib/server/services/diagram.service.js';
import type { RequestHandler } from './$types';

function createFallbackSvg(diagramType: string, reason: string): string {
	const safeType = diagramType.replace(/[^a-z0-9_-]/gi, '');
	const safeReason = reason.replace(/[<>&"']/g, '').slice(0, 120);
	return `<svg xmlns="http://www.w3.org/2000/svg" width="520" height="96" viewBox="0 0 520 96">
		<rect x="1" y="1" width="518" height="94" rx="8" fill="#18181b" stroke="#3f3f46" />
		<text x="20" y="38" fill="#f4f4f5" font-size="13" font-family="ui-sans-serif, system-ui, sans-serif" font-weight="600">
			Diagram renderer (${safeType}) unavailable
		</text>
		<text x="20" y="62" fill="#a1a1aa" font-size="11" font-family="ui-monospace, monospace">
			${safeReason}
		</text>
	</svg>`;
}

export const GET: RequestHandler = async ({ params }) => {
	await assertPermission('pages:read');
	try {
		const svg = await fetchKrokiSvg(params.type, params.payload);
		return new Response(svg, {
			headers: {
				'Content-Type': 'image/svg+xml; charset=utf-8',
				'Cache-Control': 'public, max-age=86400',
				'X-Content-Type-Options': 'nosniff'
			}
		});
	} catch (err) {
		const reason = err instanceof Error ? err.message : 'Unable to reach Kroki service';
		return new Response(createFallbackSvg(params.type, reason), {
			status: 200,
			headers: {
				'Content-Type': 'image/svg+xml; charset=utf-8',
				'Cache-Control': 'no-store'
			}
		});
	}
};
