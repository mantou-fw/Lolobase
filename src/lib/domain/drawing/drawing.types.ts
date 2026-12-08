export type DrawingTool =
	| 'select'
	| 'rectangle'
	| 'ellipse'
	| 'diamond'
	| 'arrow'
	| 'line'
	| 'freedraw'
	| 'text';

export type ExcalidrawElementType =
	| 'rectangle'
	| 'ellipse'
	| 'diamond'
	| 'arrow'
	| 'line'
	| 'freedraw'
	| 'text';

export interface ExcalidrawElement {
	id: string;
	type: ExcalidrawElementType;
	x: number;
	y: number;
	width: number;
	height: number;
	strokeColor: string;
	backgroundColor: string;
	strokeWidth: number;
	opacity: number;
	roughness?: number;
	text?: string;
	fontSize?: number;
	points?: Array<[number, number]>;
	isDeleted?: boolean;
}

export interface ExcalidrawScene {
	type: 'excalidraw';
	version: 2;
	source: string;
	elements: ExcalidrawElement[];
	appState: {
		viewBackgroundColor: string;
		gridSize: number | null;
	};
}

export interface DrawingSummary {
	id: string;
	workspaceId: string;
	title: string;
	description: string;
	elementCount: number;
	createdBy: string;
	createdAt: string;
	updatedAt: string;
}

export interface DrawingDetail extends DrawingSummary {
	sceneJson: string;
	scene: ExcalidrawScene;
}
