import { z } from 'zod';
import { normalizeSegment } from '../page/page-path.js';

export const tagNameSchema = z
	.string()
	.trim()
	.min(1, 'Tag name is required')
	.max(64, 'Tag name is too long')
	.transform((value) => normalizeSegment(value))
	.refine((value) => value.length > 0, 'Tag must contain letters or numbers');

export const renameTagSchema = z.object({
	fromTag: tagNameSchema,
	toTag: tagNameSchema
});

export const deleteTagSchema = z.object({
	tag: tagNameSchema
});
