import { isIP } from './ip.js';

// CLI consumers drive poll(); GUI consumers can attach their native socket
// watcher and call flush() on each UI turn. No thread or runtime hook is needed.
export class PollLoop {
  constructor(io) {
    this.io = io;
    this.watches = new Map();
    this.pending = [];
    this.lookups = new Set();
    this.owners = new Set();
    this.lifetime = this.io.registerLifetime?.(phase => {
      const ready = this.close();
      return phase === 1 || ready ? 1 : 0;
    });
  }
  own(close) {
    if (this.closing) throw Error('Network loop is closing');
    this.owners.add(close);
    return () => this.owners.delete(close);
  }
  defer(callback) {
    this.pending.push(callback);
    this.scheduleFlush();
  }
  scheduleFlush() {
    if (this.pending.length && this.events && !this.scheduled) {
      this.scheduled = true;
      Promise.resolve().then(() => { this.scheduled = false; this.flush(); });
    }
  }
  watch(fd, read, write, callback, referenced = true) {
    this.watches.set(fd, {fd, read, write, callback, referenced});
    // poll reports hangup and error even when the requested event mask is
    // empty. Do not repeatedly wake a paused socket until it has an interest
    // again; keep its entry so it still contributes to process lifetime.
    if (read || write) this.events?.watch(fd, read, write);
    else this.events?.remove(fd);
  }
  remove(fd) { this.watches.delete(fd); this.events?.remove(fd); }
  attach(events) {
    this.events = events;
    this.scheduleFlush();
    for (const entry of this.watches.values())
      if (entry.read || entry.write) events.watch(entry.fd, entry.read, entry.write);
  }
  wake(fd) {
    const entry = this.watches.get(fd);
    if (entry) entry.callback({readable: true, writable: true});
    this.flush();
  }
  flush() {
    if (!this.pending.length) return false;
    const pending = this.pending;
    this.pending = [];
    let next = 0;
    try {
      while (next < pending.length) {
        const callback = pending[next++];
        callback();
      }
    } catch (error) {
      this.pending = pending.slice(next).concat(this.pending);
      this.scheduleFlush();
      throw error;
    }
    return true;
  }
  resolve(host, service = null, socketType = 1) {
    return this.startResolve(host, service, socketType).promise;
  }
  startResolve(host, service = null, socketType = 1) {
    if (this.closing) return {promise:Promise.reject(Error('Network loop is closing')), cancel:() => true};
    if (isIP(host) && (service === null || /^[0-9]+$/.test(String(service)))) {
      try { return {promise:Promise.resolve(this.io.resolve(host, service, socketType, 4)), cancel:() => true}; } // AI_NUMERICHOST
      catch (error) { return {promise:Promise.reject(error), cancel:() => true}; }
    }
    return this.trackLookup(() => this.io.startLookup(host, service, socketType));
  }
  startReverseLookup(address) {
    return this.trackLookup(() => this.io.startReverseLookup(address));
  }
  trackLookup(start) {
    if (this.closing) return {promise:Promise.reject(Error('Network loop is closing')), cancel:() => true};
    const request = {};
    const promise = new Promise((resolve, reject) => {
      try {
        Object.assign(request, {operation:start(), resolve, reject});
        this.lookups.add(request);
      }
      catch (error) { reject(error); }
    });
    return {promise, cancel:() => this.cancelLookup(request)};
  }
  cancelLookup(request) {
    if (!this.lookups.has(request)) return true;
    if (!request.cancelled) {
      request.cancelled = true;
      const error = Error('Host lookup was cancelled'); error.name = 'AbortError'; error.code = 'ABORT_ERR';
      request.reject(error);
    }
    // Logical cancellation is not native completion. Some resolver workers
    // cannot stop yet; retain their input/output buffers until terminal poll.
    if (request.operation.cancel?.() === true) {
      this.lookups.delete(request);
      return true;
    }
    return false;
  }
  pollLookups() {
    let settled = false;
    for (const request of this.lookups) {
      try {
        const result = request.operation.poll();
        if (result === null) continue;
        this.lookups.delete(request);
        if (!request.cancelled && !request.settled) { request.settled = true; settled = true; request.resolve(result); }
      } catch (error) {
        if (request.operation.finished === true) this.lookups.delete(request);
        if (!request.cancelled && !request.settled) { request.settled = true; settled = true; request.reject(error); }
      }
    }
    return settled;
  }
  get active() { return this.watches.size > 0 || this.pending.length > 0 || this.lookups.size > 0; }
  get referenced() { return [...this.watches.values()].some(entry => entry.referenced) || this.pending.length > 0 || this.lookups.size > 0; }
  poll(milliseconds = 0) {
    const flushed = this.flush();
    const settled = this.pollLookups();
    // These callbacks may have queued promise jobs; return to the caller before sleeping.
    if (flushed || settled) milliseconds = 0;
    if (this.lookups.size) milliseconds = Math.min(milliseconds, 10);
    const entries = [...this.watches.values()].filter(entry => entry.read || entry.write);
    for (const ready of this.io.poll(entries, this.pending.length ? 0 : milliseconds)) {
      if (this.watches.get(ready.fd)?.callback !== ready.callback) continue;
      if (ready.readable || ready.writable) ready.callback(ready);
    }
    this.pollLookups();
    this.flush();
  }
  close() {
    if (this.closed) return true;
    this.closing = true;
    for (const close of [...this.owners]) close();
    for (const request of [...this.lookups]) this.cancelLookup(request);
    this.pollLookups();
    this.flush();
    if (this.lookups.size || this.owners.size || this.pending.length) return false;
    for (const fd of this.watches.keys()) this.events?.remove(fd);
    this.watches.clear();
    this.io.close();
    this.closed = true;
    return true;
  }
}
