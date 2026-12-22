export interface ReaderCitation {
	title: string;
	url: string;
	anchor: string;
}

export type ReaderAskStatus = 'answered' | 'unanswered' | 'unavailable';

export interface ReaderAskResult {
	status: ReaderAskStatus;
	answered: boolean;
	unanswered: boolean;
	answer: string;
	citations: ReaderCitation[];
	handoffAvailable: boolean;
	message?: string;
}

export interface ReaderHandoffResult {
	referenceId: string;
	status: 'open';
	createdAt: string;
}

export interface PublicReaderSettings {
	enabled: boolean;
	maxQuestionChars: number;
}
