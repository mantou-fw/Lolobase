import { z } from 'zod';
import type { SearchMatchType } from './fuzzy-search.js';

export type UnifiedSearchKind = 'page' | 'note' | 'task';

export const unifiedSearchScopeSchema = z.enum(['all', 'page', 'note', 'task']);
export type UnifiedSearchScope = z.infer<typeof unifiedSearchScopeSchema>;

export const unifiedSearchSchema = z.object({
	query: z.string().trim().max(200).default(''),
	scope: unifiedSearchScopeSchema.default('all'),
	tags: z.array(z.string().trim().min(1).max(40)).default([]),
	publishState: z.enum(['all', 'published', 'draft']).default('all'),
	limit: z.number().int().min(1).max(100).default(30)
});

export type UnifiedSearchInput = z.infer<typeof unifiedSearchSchema>;

export interface UnifiedSearchResult {
	kind: UnifiedSearchKind;
	id: string;
	title: string;
	subtitle: string;
	href: string;
	snippet: string;
	tags: string[];
	badge?: string;
	secondaryBadge?: string;
	score: number;
	matchType?: SearchMatchType;
	matchedTerms?: string[];
	updatedAt: string;
}
