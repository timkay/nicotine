import { utf8CString } from '../../nicotine/text.js';

// CFHost is deprecated by Apple but remains the public system host resolver
// with a caller-driven run loop. This avoids private APIs and foreign-thread JS.
export function startLookup(io, hostname, service, reverse = false) {
  if (service !== null && !/^[0-9]+$/.test(String(service))) throw Error('Expected numeric service port');
  const port = service === null ? 0 : Number(service);
  if (port > 65535) throw Error('Invalid service port');
  const cf = Native.library('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
  const network = Native.library('/System/Library/Frameworks/CFNetwork.framework/CFNetwork');
  const infoType = reverse ? 1 : 0; // kCFHostNames or kCFHostAddresses
  let host;
  if (reverse) {
    const [{address}] = io.resolve(hostname, null, 1, 4); // Numeric sockaddr only.
    const data = cf.ptr.CFDataCreate(null, address, BigInt(address.byteLength));
    if (!data) throw Error('Cannot create reverse lookup address');
    try { host = network.ptr.CFHostCreateWithAddress(null, data); }
    finally { cf.void.CFRelease(data); }
  } else {
    const name = cf.ptr.CFStringCreateWithCString(null, hostname, 0x08000100);
    if (!name) throw Error('Cannot create host lookup name');
    try { host = network.ptr.CFHostCreateWithName(null, name); }
    finally { cf.void.CFRelease(name); }
  }
  if (!host) throw Error('Cannot create system host lookup');
  // Pump only DNS callbacks. The default mode can run a socket or timer
  // callback that polls this same lookup and releases the host underneath us.
  const mode = cf.ptr.CFStringCreateWithCString(null, 'HostLookupMode', 0x08000100);
  if (!mode) { cf.void.CFRelease(host); throw Error('Cannot create host lookup run loop mode'); }
  const loop = cf.ptr.CFRunLoopGetCurrent();
  let done = false, status = 0, finished = false, cancelled = false;
  // Native callback thunks live for the engine's lifetime. Reuse one for all
  // host requests and release each request's JS handler when CFHost detaches.
  io.hostReplies ??= new Map();
  io.hostReply ??= Native.callback.void(null, 0, null, null, (_host, _type, error, data) => {
    if (data) io.hostReplies.get(Native.address(data))?.(error);
  });
  const requestId = io.hostRequestId = (io.hostRequestId || 0n) + 1n;
  const context = new ArrayBuffer(40), error = new ArrayBuffer(16);
  new DataView(context).setBigUint64(8, requestId, true); // CFHostClientContext.info
  io.hostReplies.set(requestId, streamError => {
    if (cancelled || finished) return;
    status = streamError ? new DataView(io.copy(streamError, 16)).getInt32(8, true) : 0;
    done = true;
  });
  const cleanup = () => {
    network.void.CFHostUnscheduleFromRunLoop(host, loop, mode);
    if (!network.u8.CFHostSetClient(host, null, null)) throw Error('Cannot detach host lookup callback');
    io.hostReplies.delete(requestId);
    cf.void.CFRelease(host); cf.void.CFRelease(mode);
  };
  let started = false;
  return {
    get finished() { return finished; },
    storage: {host, mode, loop, context, error},
    cancel() {
      if (finished) return true;
      cancelled = true;
      network.void.CFHostCancelInfoResolution(host, infoType);
      cleanup();
      finished = true;
      return true;
    },
    poll() {
      if (finished) throw Error('Lookup already completed');
      if (!started) {
        started = true;
        try {
          if (!network.u8.CFHostSetClient(host, io.hostReply, context)) throw Error('Cannot attach host lookup callback');
          network.void.CFHostScheduleWithRunLoop(host, loop, mode);
          if (!network.u8.CFHostStartInfoResolution(host, infoType, error)) throw Error('Cannot start system host lookup');
        } catch (failure) { cleanup(); finished = true; throw failure; }
      }
      cf.CFRunLoopRunInMode(mode, 0.0, Native.u8(1));
      if (finished || cancelled || !done) return null;
      try {
        if (status) throw Error('Cannot resolve ' + hostname + ' (resolver status ' + status + ')');
        const resolved = new Uint8Array(1);
        if (reverse) {
          const names = network.ptr.CFHostGetNames(host, resolved.buffer);
          if (!resolved[0] || !names || !cf.i64.CFArrayGetCount(names)) return '';
          const first = cf.ptr.CFArrayGetValueAtIndex(names, 0n);
          const bytes = new Uint8Array(1025);
          return cf.u8.CFStringGetCString(first, bytes.buffer, BigInt(bytes.length), 0x08000100)
            ? utf8CString(bytes.buffer) : '';
        }
        const addresses = network.ptr.CFHostGetAddressing(host, resolved.buffer);
        if (!resolved[0] || !addresses) throw Error('Host has no addresses');
        const result = [], count = Number(cf.i64.CFArrayGetCount(addresses));
        for (let index = 0; index < count; index++) {
          const data = cf.ptr.CFArrayGetValueAtIndex(addresses, BigInt(index));
          const length = Number(cf.i64.CFDataGetLength(data));
          if (length < 4 || length > 256) throw Error('Invalid host address');
          const address = io.copy(cf.ptr.CFDataGetBytePtr(data), length);
          const view = new DataView(address), family = view.getUint8(1);
          if (family !== 2 && family !== io.ipv6Family) continue;
          view.setUint16(2, port, false);
          result.push({family, address, name: io.describeAddress(address, length).address});
        }
        return result;
      } finally { cleanup(); finished = true; }
    },
  };
}
