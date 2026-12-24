import { wide } from '../../nicotine/text.js';

// Use an OVERLAPPED event, not a completion callback: Winsock never enters JS
// on a foreign thread. All borrowed input/output storage survives completion.
export function startLookup(io, host, service, socketType) {
  const name = wide(host), port = service === null ? null : wide(String(service));
  const hints = new ArrayBuffer(72), result = new BigUint64Array(1);
  new DataView(hints).setInt32(8, socketType, true);
  const overlapped = new ArrayBuffer(32), cancellation = new BigUint64Array(1);
  const event = io.kernel.i64.CreateEventW(null, 1, 0, null);
  if (!event) throw Error('Cannot create resolver completion event');
  new DataView(overlapped).setBigInt64(24, event, true);
  let status;
  try {
    status = io.api.GetAddrInfoExW(name, port, 0, null, hints, result.buffer,
      null, overlapped, null, cancellation.buffer);
    if (status !== 0 && status !== 997) throw Error('Cannot start system lookup: ' + status);
  } catch (error) { io.kernel.CloseHandle(event); throw error; }
  let finished = false;
  return {
    get finished() { return finished; },
    cancel() {
      if (finished) return true;
      // GetAddrInfoExCancel signals completion while synchronous namespace
      // providers can still run. Retain storage and Winsock until the query's
      // natural completion, even after its caller has logically cancelled.
      return false;
    },
    storage: {name, port, hints, result, overlapped, cancellation},
    poll() {
      if (finished) throw Error('Lookup already completed');
      if (status === 997) {
        // This API can poll directly and reports WSAEINPROGRESS while pending.
        // A failed event wait must not release buffers that Winsock still owns.
        const completion = io.api.GetAddrInfoExOverlappedResult(overlapped);
        if (completion === 10036) return null;
        status = completion;
      }
      finished = true;
      try {
        if (status) throw Error('Cannot resolve ' + host + ' (resolver status ' + status + ')');
        return io.readAddresses(result[0], 64, 72);
      } finally {
        if (result[0]) io.api.void.FreeAddrInfoExW(Native.pointer(result[0]));
        io.kernel.CloseHandle(event);
      }
    },
  };
}
