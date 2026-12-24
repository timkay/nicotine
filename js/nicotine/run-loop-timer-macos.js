// Fire on the main AppKit loop, including common modes during window tracking.
export class MacRunLoopTimer {
  constructor(seconds, callback) {
    this.cf = Native.library('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
    const system = Native.library('/usr/lib/libSystem.B.dylib'), slot = new BigUint64Array(1);
    const symbol = system.ptr.dlsym(-2n, 'kCFRunLoopCommonModes');
    if (Native.isNull(symbol)) throw Error('Cannot resolve timer modes');
    system.void.memcpy(slot.buffer, symbol, 8n);
    this.callback = Native.callback.void(null, null, callback);
    this.timer = this.cf.ptr.CFRunLoopTimerCreate(null, this.cf.f64.CFAbsoluteTimeGetCurrent(), Native.f64(seconds), 0n, 0n, this.callback, null);
    if (Native.isNull(this.timer)) throw Error('Cannot create main loop timer');
    this.cf.void.CFRunLoopAddTimer(this.cf.ptr.CFRunLoopGetMain(), this.timer, Native.pointer(slot[0]));
  }
  close() {
    if (!this.timer) return;
    this.cf.void.CFRunLoopTimerInvalidate(this.timer);
    this.cf.void.CFRelease(this.timer);
    this.timer = null;
  }
}
