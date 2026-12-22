import {
	isChatConfigured,
	isEmbeddingConfigured,
	isReaderAssistantEnabled,
	resolveReaderProviderConfig,
	type ReaderProviderConfig
} from '../config/reader-config.js';
import { DOC_CHUNK_EMBEDDING_DIMENSIONS } from '../db/schema.js';
import type { PublicReaderSettings } from '../../domain/reader/reader.types.js';

export type ReaderProviderErrorCode =
	| 'disabled'
	| 'timeout'
	| 'upstream'
	| 'invalid_response'
	| 'dimension_mismatch';

export class ReaderProviderError extends Error {
	readonly code: ReaderProviderErrorCode;

	constructor(code: ReaderProviderErrorCode, message: string) {
		super(message);
		this.name = 'ReaderProviderError';
		this.code = code;
	}
}

export interface ChatMessage {
	role: 'system' | 'user' | 'assistant';
	content: string;
}

export interface ProviderCallOptions {
	fetchImpl?: typeof fetch;
	config?: ReaderProviderConfig;
}

const PROVIDER_TIMEOUT_MS = 12_000;
const MAX_EMBEDDING_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_CHAT_RESPONSE_BYTES = 2 * 1024 * 1024;
const EMBEDDING_BATCH_SIZE = 32;
const MAX_EMBEDDING_INPUT_CHARS = 8000;
const MAX_CHAT_ANSWER_CHARS = 12_000;
export const MAX_PROVIDER_CONCURRENCY = 4;
export const MAX_PROVIDER_QUEUE = 32;
export const PROVIDER_ACQUIRE_TIMEOUT_MS = 10_000;

interface ProviderQueueEntry {
	resolve: (release: () => void) => void;
	reject: (error: ReaderProviderError) => void;
	timer: ReturnType<typeof setTimeout>;
}

class ProviderSemaphore {
	private active = 0;
	private queue: ProviderQueueEntry[] = [];

	async acquire(): Promise<() => void> {
		if (this.active < MAX_PROVIDER_CONCURRENCY) {
			this.active += 1;
			return () => this.release();
		}
		if (this.queue.length >= MAX_PROVIDER_QUEUE) {
			throw new ReaderProviderError('upstream', 'Provider is busy; queue limit reached');
		}
		return new Promise((resolve, reject) => {
			const entry: ProviderQueueEntry = {
				resolve,
				reject,
				timer: setTimeout(() => {
					const index = this.queue.indexOf(entry);
					if (index >= 0) this.queue.splice(index, 1);
					reject(new ReaderProviderError('timeout', 'Provider queue wait timed out'));
				}, PROVIDER_ACQUIRE_TIMEOUT_MS)
			};
			this.queue.push(entry);
		});
	}

	private release(): void {
		this.active = Math.max(0, this.active - 1);
		const next = this.queue.shift();
		if (!next) return;
		clearTimeout(next.timer);
		this.active += 1;
		next.resolve(() => this.release());
	}
}

const providerSemaphore = new ProviderSemaphore();

export function getReaderProviderConfig(): ReaderProviderConfig {
	return resolveReaderProviderConfig(process.env);
}

export function getPublicReaderSettings(): PublicReaderSettings {
	const config = getReaderProviderConfig();
	return {
		enabled: isReaderAssistantEnabled(config),
		maxQuestionChars: config.maxQuestionChars
	};
}

export function assertEmbeddingProviderConfigured(
	config: ReaderProviderConfig = getReaderProviderConfig()
): void {
	if (!isEmbeddingConfigured(config)) {
		throw new ReaderProviderError(
			'disabled',
			'Embedding provider is not configured (set EMBEDDING_API_URL and EMBEDDING_MODEL)'
		);
	}
	if (config.embeddingDimensions !== DOC_CHUNK_EMBEDDING_DIMENSIONS) {
		throw new ReaderProviderError(
			'dimension_mismatch',
			`EMBEDDING_DIMENSIONS (${config.embeddingDimensions}) must match doc_chunks.embedding dimensions (${DOC_CHUNK_EMBEDDING_DIMENSIONS})`
		);
	}
}

export function assertChatProviderConfigured(
	config: ReaderProviderConfig = getReaderProviderConfig()
): void {
	if (!isChatConfigured(config)) {
		throw new ReaderProviderError(
			'disabled',
			'Reader chat provider is not configured (set READER_CHAT_API_URL and READER_CHAT_MODEL)'
		);
	}
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

async function readJsonLimited(response: Response, maxBytes: number): Promise<unknown> {
	const contentLength = Number.parseInt(response.headers.get('content-length') ?? '', 10);
	if (Number.isFinite(contentLength) && contentLength > maxBytes) {
		await response.body?.cancel().catch(() => undefined);
		throw new ReaderProviderError('invalid_response', 'Provider response exceeded the size limit');
	}
	if (!response.body) {
		throw new ReaderProviderError('invalid_response', 'Provider returned an empty response');
	}
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (!value) continue;
		total += value.byteLength;
		if (total > maxBytes) {
			await reader.cancel().catch(() => undefined);
			throw new ReaderProviderError('invalid_response', 'Provider response exceeded the size limit');
		}
		chunks.push(value);
	}
	const combined = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		combined.set(chunk, offset);
		offset += chunk.byteLength;
	}
	try {
		return JSON.parse(new TextDecoder().decode(combined));
	} catch {
		throw new ReaderProviderError('invalid_response', 'Provider returned invalid JSON');
	}
}

async function providerFetchJson(
	url: string,
	apiKey: string,
	payload: Record<string, unknown>,
	maxBytes: number,
	fetchImpl: typeof fetch
): Promise<unknown> {
	const release = await providerSemaphore.acquire();
	try {
		const headers: Record<string, string> = {
			'Content-Type': 'application/json',
			Accept: 'application/json'
		};
		if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
		let response: Response;
		try {
			response = await fetchImpl(url, {
				method: 'POST',
				headers,
				body: JSON.stringify(payload),
				redirect: 'error',
				signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS)
			});
		} catch (error) {
			const name = error instanceof Error ? error.name : '';
			if (name === 'TimeoutError' || name === 'AbortError') {
				throw new ReaderProviderError('timeout', 'Provider request timed out');
			}
			throw new ReaderProviderError('upstream', 'Provider request failed');
		}
		if (!response.ok) {
			await response.body?.cancel().catch(() => undefined);
			throw new ReaderProviderError('upstream', `Provider returned HTTP ${response.status}`);
		}
		return await readJsonLimited(response, maxBytes);
	} finally {
		release();
	}
}

function validateEmbeddingVector(value: unknown, expectedDimensions: number): number[] {
	if (!Array.isArray(value)) {
		throw new ReaderProviderError('invalid_response', 'Provider returned an invalid embedding');
	}
	if (value.length !== expectedDimensions) {
		throw new ReaderProviderError(
			'dimension_mismatch',
			`Embedding dimension mismatch: expected ${expectedDimensions}, got ${value.length}`
		);
	}
	const vector: number[] = [];
	for (const item of value) {
		if (typeof item !== 'number' || !Number.isFinite(item)) {
			throw new ReaderProviderError('invalid_response', 'Provider returned a non-finite embedding value');
		}
		vector.push(item);
	}
	return vector;
}

export async function embedTexts(
	texts: string[],
	options: ProviderCallOptions = {}
): Promise<number[][]> {
	const config = options.config ?? getReaderProviderConfig();
	assertEmbeddingProviderConfigured(config);
	if (!Array.isArray(texts) || texts.length === 0) {
		throw new ReaderProviderError('invalid_response', 'No text provided for embedding');
	}
	for (const text of texts) {
		if (typeof text !== 'string' || !text.trim()) {
			throw new ReaderProviderError('invalid_response', 'Embedding input cannot be empty');
		}
		if (text.length > MAX_EMBEDDING_INPUT_CHARS) {
			throw new ReaderProviderError('invalid_response', 'Embedding input is too long');
		}
	}
	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	const vectors: number[][] = [];
	for (let start = 0; start < texts.length; start += EMBEDDING_BATCH_SIZE) {
		const batch = texts.slice(start, start + EMBEDDING_BATCH_SIZE);
		const payload = await providerFetchJson(
			config.embeddingApiUrl,
			config.embeddingApiKey,
			{ model: config.embeddingModel, input: batch },
			MAX_EMBEDDING_RESPONSE_BYTES,
			fetchImpl
		);
		const data = asRecord(payload)?.data;
		if (!Array.isArray(data) || data.length !== batch.length) {
			throw new ReaderProviderError('invalid_response', 'Provider returned an invalid embedding response');
		}
		const batchVectors: Array<number[] | null> = new Array(batch.length).fill(null);
		for (let index = 0; index < data.length; index += 1) {
			const item = asRecord(data[index]);
			const itemIndex =
				typeof item?.index === 'number' && Number.isInteger(item.index) ? item.index : index;
			if (itemIndex < 0 || itemIndex >= batch.length || batchVectors[itemIndex] !== null) {
				throw new ReaderProviderError('invalid_response', 'Provider returned invalid embedding indexes');
			}
			batchVectors[itemIndex] = validateEmbeddingVector(
				item?.embedding,
				config.embeddingDimensions
			);
		}
		for (const vector of batchVectors) {
			if (!vector) {
				throw new ReaderProviderError('invalid_response', 'Provider returned incomplete embeddings');
			}
			vectors.push(vector);
		}
	}
	return vectors;
}

export async function createChatCompletion(
	messages: ChatMessage[],
	options: ProviderCallOptions = {}
): Promise<string> {
	const config = options.config ?? getReaderProviderConfig();
	assertChatProviderConfigured(config);
	if (!Array.isArray(messages) || messages.length === 0) {
		throw new ReaderProviderError('invalid_response', 'No chat messages provided');
	}
	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	const payload = await providerFetchJson(
		config.chatApiUrl,
		config.chatApiKey,
		{
			model: config.chatModel,
			messages,
			temperature: 0,
			max_tokens: 900,
			stream: false
		},
		MAX_CHAT_RESPONSE_BYTES,
		fetchImpl
	);
	const choices = asRecord(payload)?.choices;
	if (!Array.isArray(choices) || choices.length === 0) {
		throw new ReaderProviderError('invalid_response', 'Provider returned an invalid chat response');
	}
	const message = asRecord(asRecord(choices[0])?.message);
	if (typeof message?.content !== 'string') {
		throw new ReaderProviderError('invalid_response', 'Provider returned an invalid chat message');
	}
	return message.content.trim().slice(0, MAX_CHAT_ANSWER_CHARS);
}
