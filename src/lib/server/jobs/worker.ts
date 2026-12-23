import { startJobQueue, stopJobQueue, type StartJobQueueOptions } from './queue.js';

/**
 * Worker-only entry point for multi-instance deployments: starts pg-boss
 * workers without the SvelteKit web server. Call stopJobWorker() on shutdown.
 */
export async function startJobWorkerOnly(options: Omit<StartJobQueueOptions, 'worker' | 'workerOnly'> = {}) {
	return startJobQueue({ ...options, worker: true, workerOnly: true });
}

export async function stopJobWorker(): Promise<void> {
	await stopJobQueue({ graceful: true, timeout: 10_000 });
}
