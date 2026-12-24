import { Worker } from '../../../nicotine/android/worker.js';
import { decodeBase64Quartets } from '../../../base64.js';
import { File } from '../../../nicotine/file.js';

// Cancelling cannot interrupt a blocking Android HTTP call immediately. Keep
// the handle until the call ends so a later fetch can reap its worker record.
const cancelledWorkers = new Set();
function reapCancelledWorkers() {
  for (const worker of cancelledWorkers) {
    try { if (worker.poll() === undefined) continue; }
    catch (_) { /* Cancellation normally finishes with a worker error. */ }
    cancelledWorkers.delete(worker);
  }
}

export class FetchAdapter {
  constructor(url, maximum, timeout, finish, options) {
    reapCancelledWorkers();
    this.finish = finish;
    const modules = File.directory().components?.['js/network/async-fetch/android/resource.json']?.worker_modules;
    if (!Array.isArray(modules)) throw Error('Android fetch worker modules are missing');
    this.worker = new Worker('js/network/async-fetch/android/worker.js', {url, maximum, timeout, ...options}, [], modules);
  }
  poll() {
    const result = this.worker.poll();
    if (result === undefined) return;
    const bytes = decodeBase64Quartets(result.base64);
    this.finish(null, {status:result.status, bytes:bytes.buffer});
  }
  cancel() {
    if (this.worker.id === null) return;
    this.worker.cancel();
    cancelledWorkers.add(this.worker);
  }
}
