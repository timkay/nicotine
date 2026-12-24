import { notImplemented } from './errors.js';

// This host executes one JavaScript context on the main thread. Packages may
// inspect that fact without requiring optional worker-based transports.
export const isMainThread = true;
export const threadId = 0;
export const parentPort = null;
export const workerData = undefined;
export const resourceLimits = {};

export class Worker {
  constructor() { notImplemented('worker_threads.Worker'); }
}

export default { isMainThread, threadId, parentPort, workerData, resourceLimits, Worker };
