import { bytesOf } from '../../bytes.js';

// glibc performs the system/NSS lookup on its workers. QuickJS only submits and
// polls; no JS callback runs on a native thread. Keep every input alive until
// gai_error confirms completion or gai_cancel removes a queued request.
export function startLookup(io, host, service, socketType) {
  const name = bytesOf(host + '\0'), port = service === null ? null : bytesOf(service + '\0');
  const hints = new ArrayBuffer(48);
  new DataView(hints).setInt32(8, socketType, true);
  const request = new ArrayBuffer(56), fields = new DataView(request);
  fields.setBigUint64(0, Native.address(name.buffer), true);
  fields.setBigUint64(8, port ? Native.address(port.buffer) : 0n, true);
  fields.setBigUint64(16, Native.address(hints), true);
  const list = new BigUint64Array([Native.address(request)]);
  const notification = new ArrayBuffer(64);
  new DataView(notification).setInt32(12, 1, true); // SIGEV_NONE
  const status = io.api.getaddrinfo_a(1, list.buffer, 1, notification); // GAI_NOWAIT
  if (status) throw Error('Cannot start system lookup: ' + status);
  let finished = false, cancellationRequested = false;
  return {
    get finished() { return finished; },
    cancel() {
      if (finished) return true;
      if (!cancellationRequested) {
        cancellationRequested = true;
        // glibc removes queued work under its request mutex before returning
        // EAI_CANCELED. It leaves gaicb.__return as EAI_INPROGRESS in that
        // path; the cancel return itself proves no worker retains our inputs.
        if (io.api.gai_cancel(request) === -101) {
          finished = true;
          return true;
        }
      }
      // Running or already completed work still needs poll to reclaim results.
      return false;
    },
    // Native code borrows these pointers until completion.
    storage: {name, port, hints, request, list, notification},
    poll() {
      if (finished) throw Error('Lookup already completed');
      const result = io.api.gai_error(request);
      if (result === -100) return null; // EAI_INPROGRESS
      finished = true;
      const head = fields.getBigUint64(24, true);
      try {
        if (result) throw Error('Cannot resolve ' + host + ' (resolver status ' + result + ')');
        return io.readAddresses(head);
      } finally { if (head) io.api.void.freeaddrinfo(Native.pointer(head)); }
    },
  };
}
