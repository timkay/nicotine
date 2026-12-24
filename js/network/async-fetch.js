import { FetchAdapter } from './async-fetch/adapter.js';

// Bounded asynchronous HTTP request. Call poll from the owning event loop until
// done; the result is {status, bytes}, where bytes is an ArrayBuffer.
export class AsyncFetch {
  constructor(url, {maxBytes = 2 * 1048576, timeoutMs = 30000, method = 'GET', headers = {}, body} = {}) {
    const address = typeof url === 'string' && url.match(/^https?:\/\/(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(?::([0-9]{1,5}))?([/?][^\s#]*)?$/);
    if (!address || address[2] && (Number(address[2]) < 1 || Number(address[2]) > 65535))
      throw Error('Expected an HTTP or HTTPS URL without credentials or fragment');
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 2147483647 ||
        !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647)
      throw Error('Invalid fetch limits');
    if (!['GET', 'POST'].includes(method) || (body !== undefined && (method !== 'POST' || typeof body !== 'string')))
      throw Error('Invalid fetch method or body');
    this.deadline = performance.now() + timeoutMs;
    this.maxBytes = maxBytes;
    this.done = false;
    this.adapter = new FetchAdapter(url, maxBytes, timeoutMs, (error, result) => this.finish(error, result), {method, headers, body});
  }
  poll() {
    if (this.done) return;
    if (performance.now() >= this.deadline) return this.finish(Error('Fetch timed out'));
    try { this.adapter.poll(); } catch (error) { this.finish(error); }
  }
  finish(error, result) {
    if (this.done) return;
    if (!error && (!(result?.bytes instanceof ArrayBuffer) || result.bytes.byteLength > this.maxBytes ||
        !Number.isInteger(result.status) || result.status < 100 || result.status > 599))
      error = Error('Invalid fetch response');
    this.done = true;
    this.error = error || null;
    this.result = error ? null : result;
    if (error) this.adapter?.cancel();
  }
  cancel() {
    this.finish(Error('Fetch cancelled'));
  }
}
