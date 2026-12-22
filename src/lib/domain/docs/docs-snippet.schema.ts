import { z } from 'zod';
import { normalizeSegment } from '../page/page-path.js';

export const docsSnippetInputSchema = z.object({
	name: z
		.string()
		.trim()
		.min(1, 'Snippet name is required')
		.max(80)
		.refine(
			(value) => !['__proto__', 'constructor', 'prototype'].includes(value.toLowerCase()),
			'Reserved snippet name'
		)
		.transform((value) => normalizeSegment(value))
		.refine(
			(value) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value),
			'Snippet name must contain letters, numbers, or hyphens'
		),
	title: z.string().trim().max(120).optional().default(''),
	content: z.string().min(1, 'Snippet content is required').max(100_000)
});

export type DocsSnippetInput = z.infer<typeof docsSnippetInputSchema>;
