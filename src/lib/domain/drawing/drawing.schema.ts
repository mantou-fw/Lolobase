import { z } from 'zod';
import type { ExcalidrawElement, ExcalidrawScene } from './drawing.types.js';

export const createDrawingSchema = z.object({
	title: z.string().trim().min(1, 'Drawing title is required').max(120),
	description: z.string().trim().max(300).optional().default(''),
	sceneJson: z.string().max(2_000_000).optional().default('')
});

export const updateDrawingSchema = z.object({
	id: z.string().trim().min(1, 'Drawing ID is required'),
	title: z.string().trim().min(1, 'Drawing title is required').max(120),
	description: z.string().trim().max(300).optional().default(''),
	sceneJson: z.string().min(2).max(2_000_000)
});

export const deleteDrawingSchema = z.object({
	id: z.string().trim().min(1, 'Drawing ID is required')
});

export function createEmptyExcalidrawScene(): ExcalidrawScene {
	return {
		type: 'excalidraw',
		version: 2,
		source: 'wiki-kb-local',
		elements: [],
		appState: {
			viewBackgroundColor: 'transparent',
			gridSize: 20
		}
	};
}

function isSupportedElement(candidate: unknown): candidate is ExcalidrawElement {
	if (!candidate || typeof candidate !== 'object') return false;
	const el = candidate as Record<string, unknown>;
	const validTypes = new Set([
		'rectangle',
		'ellipse',
		'diamond',
		'arrow',
		'line',
		'freedraw',
		'text'
	]);
	return (
		typeof el.id === 'string' &&
		typeof el.type === 'string' &&
		validTypes.has(el.type) &&
		typeof el.x === 'number' &&
		typeof el.y === 'number' &&
		el.isDeleted !== true
	);
}

export function parseExcalidrawScene(rawJson: string): ExcalidrawScene {
	if (!rawJson.trim()) return createEmptyExcalidrawScene();
	try {
		const parsed = JSON.parse(rawJson) as Record<string, unknown>;
		const rawElements = Array.isArray(parsed.elements) ? parsed.elements : [];
		const elements = rawElements.filter(isSupportedElement).map((el) => ({
			...el,
			width: typeof el.width === 'number' ? el.width : 120,
			height: typeof el.height === 'number' ? el.height : 60,
			strokeColor: typeof el.strokeColor === 'string' ? el.strokeColor : '#1e293b',
			backgroundColor: typeof el.backgroundColor === 'string' ? el.backgroundColor : 'transparent',
			strokeWidth: typeof el.strokeWidth === 'number' ? el.strokeWidth : 2,
			opacity: typeof el.opacity === 'number' ? el.opacity : 100
		}));

		const appStateRaw =
			parsed.appState && typeof parsed.appState === 'object'
				? (parsed.appState as Record<string, unknown>)
				: {};

		return {
			type: 'excalidraw',
			version: 2,
			source: typeof parsed.source === 'string' ? parsed.source : 'wiki-kb-local',
			elements,
			appState: {
				viewBackgroundColor:
					typeof appStateRaw.viewBackgroundColor === 'string'
						? appStateRaw.viewBackgroundColor
						: 'transparent',
				gridSize: typeof appStateRaw.gridSize === 'number' ? appStateRaw.gridSize : 20
			}
		};
	} catch {
		return createEmptyExcalidrawScene();
	}
}

export type CreateDrawingInput = z.infer<typeof createDrawingSchema>;
export type UpdateDrawingInput = z.infer<typeof updateDrawingSchema>;
