import { z } from 'zod';
import type { ExcalidrawElement, ExcalidrawElementType, ExcalidrawScene } from './drawing.types.js';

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

const VALID_ELEMENT_TYPES = new Set<ExcalidrawElementType>([
	'rectangle',
	'ellipse',
	'diamond',
	'arrow',
	'line',
	'freedraw',
	'text'
]);
const MAX_SCENE_BYTES = 2_000_000;
const MAX_ELEMENTS = 1000;
const MAX_POINTS = 10_000;
const COORD_LIMIT = 100_000;
const SIZE_LIMIT = 100_000;

function finiteNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}

function clampNumber(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function boundedNumber(
	value: unknown,
	fallback: number,
	min: number,
	max: number,
	rejectWhenProvided = false
): number | null {
	if (value === undefined || value === null) return fallback;
	if (!finiteNumber(value)) return rejectWhenProvided ? null : fallback;
	return clampNumber(value, min, max);
}

function safeColor(value: unknown, fallback: string): string {
	if (typeof value !== 'string') return fallback;
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > 80 || /[\u0000-\u001f\u007f<>"'\\]/.test(trimmed)) return fallback;
	if (/^#[0-9a-fA-F]{3,8}$/.test(trimmed)) return trimmed;
	if (/^(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/+-]+\)$/i.test(trimmed)) return trimmed;
	if (/^[a-z]{3,20}$/i.test(trimmed)) return trimmed;
	return fallback;
}

function parsePoints(raw: unknown): Array<[number, number]> | null {
	if (raw === undefined || raw === null) return [];
	if (!Array.isArray(raw) || raw.length > MAX_POINTS) return null;
	const points: Array<[number, number]> = [];
	for (const entry of raw) {
		if (!Array.isArray(entry) || entry.length < 2) return null;
		const [x, y] = entry;
		if (!finiteNumber(x) || !finiteNumber(y)) return null;
		points.push([
			clampNumber(x, -COORD_LIMIT, COORD_LIMIT),
			clampNumber(y, -COORD_LIMIT, COORD_LIMIT)
		]);
	}
	return points;
}

function parseElement(candidate: unknown): ExcalidrawElement | null {
	if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
	const el = candidate as Record<string, unknown>;
	if (typeof el.id !== 'string' || !el.id.trim() || el.id.length > 128) return null;
	if (typeof el.type !== 'string' || !VALID_ELEMENT_TYPES.has(el.type as ExcalidrawElementType)) {
		return null;
	}
	if (el.isDeleted === true) return null;
	if (!finiteNumber(el.x) || !finiteNumber(el.y)) return null;

	const x = clampNumber(el.x, -COORD_LIMIT, COORD_LIMIT);
	const y = clampNumber(el.y, -COORD_LIMIT, COORD_LIMIT);
	const width = boundedNumber(el.width, 120, -SIZE_LIMIT, SIZE_LIMIT, true);
	const height = boundedNumber(el.height, 60, -SIZE_LIMIT, SIZE_LIMIT, true);
	const strokeWidth = boundedNumber(el.strokeWidth, 2, 0.1, 100, true);
	const opacity = boundedNumber(el.opacity, 100, 0, 100, true);
	if (width === null || height === null || strokeWidth === null || opacity === null) return null;

	const points = parsePoints(el.points);
	if (points === null) return null;

	let fontSize: number | undefined;
	if (el.type === 'text') {
		const parsedFontSize = boundedNumber(el.fontSize, 18, 4, 512, true);
		if (parsedFontSize === null) return null;
		fontSize = parsedFontSize;
	}

	const text = typeof el.text === 'string' ? el.text.slice(0, 10_000) : '';
	const result: ExcalidrawElement = {
		id: el.id.trim(),
		type: el.type as ExcalidrawElementType,
		x,
		y,
		width,
		height,
		strokeColor: safeColor(el.strokeColor, '#1e293b'),
		backgroundColor: safeColor(el.backgroundColor, 'transparent'),
		strokeWidth,
		opacity,
		points: points.length > 0 ? points : undefined,
		isDeleted: false
	};
	if (typeof el.roughness === 'number' && Number.isFinite(el.roughness)) {
		result.roughness = clampNumber(el.roughness, 0, 10);
	}
	if (text) result.text = text;
	if (fontSize !== undefined) result.fontSize = fontSize;
	return result;
}

function utf8ByteLength(value: string): number {
	return new TextEncoder().encode(value).length;
}

export function parseExcalidrawScene(rawJson: string): ExcalidrawScene {
	if (!rawJson.trim()) return createEmptyExcalidrawScene();
	if (utf8ByteLength(rawJson) > MAX_SCENE_BYTES) return createEmptyExcalidrawScene();
	try {
		const parsed = JSON.parse(rawJson) as unknown;
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return createEmptyExcalidrawScene();
		}
		const record = parsed as Record<string, unknown>;
		const rawElements = Array.isArray(record.elements)
			? record.elements.slice(0, MAX_ELEMENTS)
			: [];
		const elements = rawElements
			.map(parseElement)
			.filter((element): element is ExcalidrawElement => element !== null);

		const appStateRaw =
			record.appState && typeof record.appState === 'object' && !Array.isArray(record.appState)
				? (record.appState as Record<string, unknown>)
				: {};

		return {
			type: 'excalidraw',
			version: 2,
			source:
				typeof record.source === 'string'
					? record.source.slice(0, 120)
					: 'wiki-kb-local',
			elements,
			appState: {
				viewBackgroundColor: safeColor(appStateRaw.viewBackgroundColor, 'transparent'),
				gridSize: finiteNumber(appStateRaw.gridSize)
					? clampNumber(appStateRaw.gridSize, 1, 500)
					: null
			}
		};
	} catch {
		return createEmptyExcalidrawScene();
	}
}

export type CreateDrawingInput = z.infer<typeof createDrawingSchema>;
export type UpdateDrawingInput = z.infer<typeof updateDrawingSchema>;
