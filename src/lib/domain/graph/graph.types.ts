export interface GraphNode {
	id: string;
	path: string;
	title: string;
	tags: string[];
	inboundCount: number;
	outboundCount: number;
}

export interface GraphEdge {
	sourcePath: string;
	targetPath: string;
}

export interface BrokenLinkItem {
	sourcePath: string;
	sourceTitle: string;
	targetPath: string;
}

export interface KnowledgeGraph {
	nodes: GraphNode[];
	edges: GraphEdge[];
	orphanPaths: string[];
	brokenLinks: BrokenLinkItem[];
}
