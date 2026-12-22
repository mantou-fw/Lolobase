import { assertPermission } from '#lib/server/security/auth-guard.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
	await assertPermission('workspaces:manage');
	return {};
};
