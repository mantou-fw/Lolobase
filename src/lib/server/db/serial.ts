// A single embedded server can have overlapping requests. Serialize only
// operations that read then write the same logical resource. A failed job
// must not leave later callers blocked or keep old keys in memory.
const tails = new Map<string, Promise<void>>();

export async function serial<T>(key: string, run: () => Promise<T>): Promise<T> {
	const previous = tails.get(key) ?? Promise.resolve();
	const result = previous.then(run);
	const tail = result.then(() => undefined, () => undefined);
	tails.set(key, tail);
	try {
		return await result;
	} finally {
		if (tails.get(key) === tail) tails.delete(key);
	}
}
