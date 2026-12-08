import type { FolderItem } from '../folder/folder.types.js';
import { formatSegmentLabel, normalizePagePath } from './page-path.js';
import type { PageSummary, TreeNode } from './page.types.js';

function createFolderNode(name: string, path: string, label?: string, icon?: string): TreeNode {
	return {
		name,
		label: label || formatSegmentLabel(name),
		path,
		kind: 'folder',
		icon: icon ?? '',
		isPinned: false,
		children: []
	};
}

function createPageNode(page: PageSummary, segment: string): TreeNode {
	return {
		name: segment,
		label: page.title,
		path: page.path,
		kind: 'page',
		icon: page.icon,
		isPinned: page.isPinned,
		publishState: page.publishState,
		pageId: page.id,
		children: []
	};
}

function findOrCreateFolder(
	nodes: TreeNode[],
	name: string,
	path: string,
	label?: string,
	icon?: string
): TreeNode {
	const existing = nodes.find((node) => node.path === path);
	if (existing) {
		if (existing.kind === 'folder') {
			if (label) existing.label = label;
			if (icon) existing.icon = icon;
		}
		return existing;
	}
	const folder = createFolderNode(name, path, label, icon);
	nodes.push(folder);
	return folder;
}

function insertFolderIntoTree(root: TreeNode[], folder: FolderItem): void {
	const normalized = normalizePagePath(folder.path);
	if (!normalized) return;

	const segments = normalized.split('/');
	let currentLevel = root;

	for (let i = 0; i < segments.length; i++) {
		const segment = segments[i];
		const folderPath = segments.slice(0, i + 1).join('/');
		const isTarget = i === segments.length - 1;
		const node = findOrCreateFolder(
			currentLevel,
			segment,
			folderPath,
			isTarget ? folder.label : undefined,
			isTarget ? folder.icon : undefined
		);
		currentLevel = node.children;
	}
}

function insertPageIntoTree(root: TreeNode[], page: PageSummary): void {
	const normalized = normalizePagePath(page.path);
	if (!normalized) return;

	const segments = normalized.split('/');
	let currentLevel = root;

	for (let i = 0; i < segments.length - 1; i++) {
		const segment = segments[i];
		const folderPath = segments.slice(0, i + 1).join('/');
		const folder = findOrCreateFolder(currentLevel, segment, folderPath);
		currentLevel = folder.children;
	}

	const leafSegment = segments[segments.length - 1];
	const existingAtLeaf = currentLevel.find((node) => node.path === normalized);
	if (existingAtLeaf) {
		existingAtLeaf.label = page.title;
		existingAtLeaf.kind = 'page';
		existingAtLeaf.icon = page.icon;
		existingAtLeaf.isPinned = page.isPinned;
		existingAtLeaf.publishState = page.publishState;
		existingAtLeaf.pageId = page.id;
		return;
	}

	currentLevel.push(createPageNode(page, leafSegment));
}

export function sortTreeNodes(nodes: TreeNode[]): TreeNode[] {
	return [...nodes]
		.map((node) => ({
			...node,
			children: sortTreeNodes(node.children)
		}))
		.sort((a, b) => {
			if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
			if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
			return a.label.localeCompare(b.label, undefined, { sensitivity: 'base' });
		});
}

export function buildPageTree(pages: PageSummary[], folders: FolderItem[] = []): TreeNode[] {
	const root: TreeNode[] = [];
	for (const folder of folders) {
		insertFolderIntoTree(root, folder);
	}
	for (const page of pages) {
		insertPageIntoTree(root, page);
	}
	return sortTreeNodes(root);
}

export function countTreePages(nodes: TreeNode[]): number {
	let total = 0;
	for (const node of nodes) {
		if (node.kind === 'page') total += 1;
		total += countTreePages(node.children);
	}
	return total;
}
