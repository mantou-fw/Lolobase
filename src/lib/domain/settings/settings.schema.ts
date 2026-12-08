import { z } from 'zod';
import { pagePathSchema } from '../page/page.schema.js';

export const updateSettingsSchema = z.object({
	siteTitle: z.string().trim().min(1, 'Site title is required').max(100),
	siteDescription: z.string().trim().max(240).optional().default(''),
	homePath: pagePathSchema,
	showDraftsInSidebar: z.boolean().optional().default(true),
	requireApprovalForEdits: z.boolean().optional().default(false)
});

export const loginPassphraseSchema = z.object({
	passphrase: z.string().min(1, 'Passphrase is required').max(256)
});

export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;
