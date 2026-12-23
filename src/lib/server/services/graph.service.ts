import type { BrokenLinkItem, GraphNode, KnowledgeGraph } from '../../domain/graph/graph.types.js';
import { canRead, canViewPage, type Reader } from '../../domain/page/page-access.js';
import type { RbacRole } from '../../domain/rbac/rbac.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { findBrokenLinksByWorkspace, listAllGraphEdges } from '../repositories/link.repo.js';
import { findAllPages } from '../repositories/page.repo.js';

export async function buildKnowledgeGraph(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	role?: RbacRole | null,
	reader?: Reader
): Promise<KnowledgeGraph> {
	const [allPages, allEdges, brokenRecords] = await Promise.all([
		findAllPages(workspaceId),
		listAllGraphEdges(workspaceId),
		findBrokenLinksByWorkspace(workspaceId)
	]);
	const pages = allPages.filter((page) =>
		reader ? canRead(reader, page) : canViewPage(role, page)
	);
	const existingPaths = new Set(pages.map((page) => page.path));
	const edges = allEdges.filter(
		(edge) => existingPaths.has(edge.sourcePath) && existingPaths.has(edge.targetPath)
	);
	const inboundCounts = new Map<string, number>();
	const outboundCounts = new Map<string, number>();

	for (const edge of edges) {
		outboundCounts.set(edge.sourcePath, (outboundCounts.get(edge.sourcePath) ?? 0) + 1);
		inboundCounts.set(edge.targetPath, (inboundCounts.get(edge.targetPath) ?? 0) + 1);
	}

	const nodes: GraphNode[] = pages.map((page) => ({
		id: page.id,
		path: page.path,
		title: page.title,
		tags: page.tags,
		inboundCount: inboundCounts.get(page.path) ?? 0,
		outboundCount: outboundCounts.get(page.path) ?? 0
	}));

	const orphanPaths = nodes
		.filter((node) => node.inboundCount === 0 && node.outboundCount === 0)
		.map((node) => node.path);

	const brokenLinks: BrokenLinkItem[] = brokenRecords
		.filter(
			(record) =>
				existingPaths.has(record.sourcePath) && !existingPaths.has(record.targetPath)
		)
		.map((record) => ({
			sourcePath: record.sourcePath,
			sourceTitle: record.sourceTitle,
			targetPath: record.targetPath
		}));

	return { nodes, edges, orphanPaths, brokenLinks };
}
