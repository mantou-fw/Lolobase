export function formatRelativeDate(isoDate: string): string {
	const timestamp = Date.parse(isoDate);
	if (Number.isNaN(timestamp)) return '';

	const diffSeconds = Math.round((Date.now() - timestamp) / 1000);
	if (diffSeconds < 60) return 'just now';
	if (diffSeconds < 3600) return `${Math.floor(diffSeconds / 60)}m ago`;
	if (diffSeconds < 86400) return `${Math.floor(diffSeconds / 3600)}h ago`;
	if (diffSeconds < 86400 * 7) return `${Math.floor(diffSeconds / 86400)}d ago`;

	return new Intl.DateTimeFormat(undefined, {
		year: 'numeric',
		month: 'short',
		day: 'numeric'
	}).format(new Date(timestamp));
}

export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function estimateReadingTime(text: string): { words: number; minutes: number } {
	const words = text.trim() ? text.trim().split(/\s+/).length : 0;
	const minutes = Math.max(1, Math.ceil(words / 220));
	return { words, minutes };
}
