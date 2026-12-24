// iOS supports CFSocket (CFFileDescriptor is macOS-only). Readiness callbacks
// run on the main loop and never consume data or own the native descriptor.
export class SocketEvents {
  constructor(wake) {
    this.cf = Native.library('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
    this.watches = new Map();
    this.loop = this.cf.ptr.CFRunLoopGetMain();
    const system = Native.library('/usr/lib/libSystem.B.dylib');
    const symbol = system.ptr.dlsym(-2n, 'kCFRunLoopCommonModes');
    if (Native.isNull(symbol)) throw Error('Cannot resolve CoreFoundation common modes');
    const slot = new BigUint64Array(1);
    system.void.memcpy(slot.buffer, symbol, 8n);
    this.mode = Native.pointer(slot[0]);
    this.callback = Native.callback.void(null, 0n, null, null, null,
      socket => wake(this.cf.CFSocketGetNative(socket)));
  }
  watch(socket, read, write) {
    const flags = (read ? 1n : 0n) | (write ? 8n : 0n);
    let watch = this.watches.get(socket);
    if (!flags) { this.remove(socket); return; }
    if (!watch) {
      const reference = this.cf.ptr.CFSocketCreateWithNative(null, socket, 9n, this.callback, null);
      if (Native.isNull(reference)) throw Error('Cannot watch native socket');
      // Preserve SO_ERROR for the caller. Disable automatic rearming and close
      // on invalidation: NativeSockets owns both error checking and close().
      this.cf.void.CFSocketSetSocketFlags(reference, 64n);
      const source = this.cf.ptr.CFSocketCreateRunLoopSource(null, reference, 0n);
      if (Native.isNull(source)) {
        this.cf.void.CFSocketInvalidate(reference); this.cf.void.CFRelease(reference);
        throw Error('Cannot schedule native socket');
      }
      watch = {reference, source}; this.watches.set(socket, watch);
      this.cf.void.CFRunLoopAddSource(this.loop, source, this.mode);
    }
    this.cf.void.CFSocketDisableCallBacks(watch.reference, 9n);
    this.cf.void.CFSocketEnableCallBacks(watch.reference, flags);
  }
  remove(socket) {
    const watch = this.watches.get(socket);
    if (!watch) return;
    this.watches.delete(socket);
    this.cf.void.CFRunLoopRemoveSource(this.loop, watch.source, this.mode);
    this.cf.void.CFSocketInvalidate(watch.reference);
    this.cf.void.CFRelease(watch.source); this.cf.void.CFRelease(watch.reference);
  }
  close() { for (const socket of this.watches.keys()) this.remove(socket); }
}
