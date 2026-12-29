'use strict';
const { notImplemented } = require('../../errors.js');

// This host executes one JavaScript context on the main thread. Packages may
// inspect that fact without requiring optional worker-based transports.
const isMainThread = true;
const threadId = 0;
const parentPort = null;
const workerData = undefined;
const resourceLimits = {};

class Worker {
  constructor() { notImplemented('worker_threads.Worker'); }
}

module.exports = { isMainThread, threadId, parentPort, workerData, resourceLimits, Worker };
