export class SocketEvents {
  constructor(wake) {
    this.cf = Native.library('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
    this.watches = new Map();
    this.loop = this.cf.ptr.CFRunLoopGetMain();
    // CoreFoundation treats common modes as a sentinel pointer, not an
    // arbitrary CFString containing the same text.
    const system = Native.library('/usr/lib/libSystem.B.dylib');
    const slot = new BigUint64Array(1);
    const symbol = system.ptr.dlsym(-2n, 'kCFRunLoopCommonModes');
    if (Native.isNull(symbol)) throw Error('Cannot resolve CoreFoundation common modes');
    system.void.memcpy(slot.buffer, symbol, 8n);
    this.mode = Native.pointer(slot[0]);
    this.callback = Native.callback.void(null, 0n, null, (descriptor) => wake(this.cf.CFFileDescriptorGetNativeDescriptor(descriptor)));
  }
  watch(socket, read, write) {
    const flags = (read ? 1n : 0n) | (write ? 2n : 0n);
    let watch = this.watches.get(socket);
    if (!flags) { this.remove(socket); return; }
    if (!watch) {
      const descriptor = this.cf.ptr.CFFileDescriptorCreate(null, socket, false, this.callback, null);
      if (Native.isNull(descriptor)) throw Error('Cannot watch native socket');
      const source = this.cf.ptr.CFFileDescriptorCreateRunLoopSource(null, descriptor, 0n);
      if (Native.isNull(source)) { this.cf.void.CFRelease(descriptor); throw Error('Cannot schedule native socket'); }
      watch = {descriptor, source}; this.watches.set(socket, watch);
      this.cf.void.CFRunLoopAddSource(this.loop, source, this.mode);
    }
    // CFFileDescriptor callbacks are one-shot; rearm after every bounded drain.
    this.cf.void.CFFileDescriptorDisableCallBacks(watch.descriptor, 3n);
    this.cf.void.CFFileDescriptorEnableCallBacks(watch.descriptor, flags);
  }
  remove(socket) {
    const watch = this.watches.get(socket);
    if (!watch) return;
    this.watches.delete(socket);
    this.cf.void.CFRunLoopRemoveSource(this.loop, watch.source, this.mode);
    this.cf.void.CFFileDescriptorInvalidate(watch.descriptor);
    this.cf.void.CFRelease(watch.source); this.cf.void.CFRelease(watch.descriptor);
  }
  close() {
    for (const socket of this.watches.keys()) this.remove(socket);
  }
}
