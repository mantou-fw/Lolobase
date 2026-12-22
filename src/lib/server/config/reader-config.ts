export const DEFAULT_EMBEDDING_DIMENSIONS = 1536;
export const DEFAULT_READER_MAX_QUESTION_CHARS = 1000;
export const MAX_READER_QUESTION_CHARS = 8000;
export const MAX_EMBEDDING_DIMENSIONS = 8192;

export interface ReaderProviderConfig {
	enabled: boolean;
	embeddingApiUrl: string;
	embeddingApiKey: string;
	embeddingModel: string;
	embeddingDimensions: number;
	chatApiUrl: string;
	chatApiKey: string;
	chatModel: string;
	maxQuestionChars: number;
}

export type ReaderEnvSource = Record<string, string | undefined>;

function parsePositiveInt(value: string | undefined, fallback: number, max: number): number {
	const parsed = Number.parseInt(value?.trim() ?? '', 10);
	if (!Number.isFinite(parsed) || parsed <= 0 || parsed > max) return fallback;
	return parsed;
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
	const normalized = value?.trim().toLowerCase();
	if (!normalized) return fallback;
	if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
	if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
	return fallback;
}

/** HTTP(S) endpoint without embedded credentials; invalid values disable that provider. */
export function sanitizeProviderEndpoint(raw: string | undefined): string {
	const trimmed = raw?.trim();
	if (!trimmed) return '';
	try {
		const parsed = new URL(trimmed);
		if (
			(parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
			!parsed.hostname ||
			parsed.username ||
			parsed.password
		) {
			return '';
		}
		return parsed.toString().replace(/\/+$/, '');
	} catch {
		return '';
	}
}

export function resolveReaderProviderConfig(env: ReaderEnvSource): ReaderProviderConfig {
	return {
		enabled: parseBoolean(env.READER_RAG_ENABLED, false),
		embeddingApiUrl: sanitizeProviderEndpoint(env.EMBEDDING_API_URL),
		embeddingApiKey: env.EMBEDDING_API_KEY?.trim() ?? '',
		embeddingModel: env.EMBEDDING_MODEL?.trim() ?? '',
		embeddingDimensions: parsePositiveInt(
			env.EMBEDDING_DIMENSIONS,
			DEFAULT_EMBEDDING_DIMENSIONS,
			MAX_EMBEDDING_DIMENSIONS
		),
		chatApiUrl: sanitizeProviderEndpoint(env.READER_CHAT_API_URL),
		chatApiKey: env.READER_CHAT_API_KEY?.trim() ?? '',
		chatModel: env.READER_CHAT_MODEL?.trim() ?? '',
		maxQuestionChars: parsePositiveInt(
			env.READER_MAX_QUESTION_CHARS,
			DEFAULT_READER_MAX_QUESTION_CHARS,
			MAX_READER_QUESTION_CHARS
		)
	};
}

export function isEmbeddingConfigured(config: ReaderProviderConfig): boolean {
	return Boolean(config.embeddingApiUrl && config.embeddingModel);
}

export function isChatConfigured(config: ReaderProviderConfig): boolean {
	return Boolean(config.chatApiUrl && config.chatModel);
}

export function isReaderAssistantEnabled(config: ReaderProviderConfig): boolean {
	return config.enabled && isEmbeddingConfigured(config) && isChatConfigured(config);
}
