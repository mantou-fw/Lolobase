import type {
	DocsManifest,
	DocsManifestBranding,
	DocsManifestVersion
} from './docs-manifest.js';

export interface PublicDocsNavPage {
	path: string;
	title: string;
	icon: string;
}

export interface PublicDocsNavGroup {
	title: string;
	pages: PublicDocsNavPage[];
}

export interface PublicDocsShell {
	workspaceSlug: string;
	workspaceName: string;
	description: string;
	homePath: string;
	branding: DocsManifestBranding;
	groups: PublicDocsNavGroup[];
	tabs: Array<{ title: string; groups: PublicDocsNavGroup[]; pages: PublicDocsNavPage[] }>;
	versions: DocsManifestVersion[];
	manifest: DocsManifest;
}

export interface PublicDocsSeoMeta {
	title: string;
	description: string;
	canonicalUrl: string;
	ogType: 'article';
	ogUrl: string;
	ogSiteName: string;
	twitterCard: 'summary';
	twitterTitle: string;
	twitterDescription: string;
	logo: string;
}

export interface PublicDocsPageData {
	workspaceSlug: string;
	path: string;
	title: string;
	description: string;
	icon: string;
	updatedAt: string;
	html: string;
	toc: Array<{ id: string; text: string; depth: number }>;
	branding: DocsManifestBranding;
	shell: PublicDocsShell;
	meta: PublicDocsSeoMeta;
	openapi?: { summary: unknown; html: string };
	versions: DocsManifestVersion[];
	currentVersionId: string;
}

export interface PublicDocsPageResolution {
	redirectTo?: string;
	page?: PublicDocsPageData;
}
