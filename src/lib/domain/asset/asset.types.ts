export type AssetKind = 'image' | 'document' | 'other';

export interface AssetItem {
	id: string;
	fileName: string;
	mimeType: string;
	kind: AssetKind;
	sizeBytes: number;
	url: string;
	createdAt: string;
}
