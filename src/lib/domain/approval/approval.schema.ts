import { z } from 'zod';
import { pagePathSchema, publishStateSchema, tagListSchema } from '../page/page.schema.js';

export const approvalStatusFilterSchema = z.enum(['all', 'pending', 'approved', 'rejected']);

export const submitEditProposalSchema = z.object({
	pagePath: pagePathSchema,
	title: z.string().trim().min(1, 'Title is required').max(180),
	description: z.string().trim().max(400).optional().default(''),
	icon: z.string().trim().max(16).optional().default(''),
	content: z.string().max(500_000).optional().default(''),
	tags: tagListSchema,
	publishState: publishStateSchema.optional().default('published'),
	reason: z.string().trim().max(240).optional().default('')
});

export const reviewEditProposalSchema = z.object({
	proposalId: z.string().trim().min(1, 'Proposal ID is required'),
	decision: z.enum(['approve', 'reject']),
	reviewNote: z.string().trim().max(400).optional().default('')
});

export type SubmitEditProposalInput = z.infer<typeof submitEditProposalSchema>;
export type ReviewEditProposalInput = z.infer<typeof reviewEditProposalSchema>;
