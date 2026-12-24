import { startLookup } from './resolver-mac.js';
import * as readiness from './readiness-posix.js';
import { PosixNetworkAdapter } from './posix.js';

export class Adapter extends PosixNetworkAdapter {
  startLookup(host, service) { return startLookup(this, host, service); }
  startReverseLookup(address) { return startLookup(this, address, null, true); }
  registerLifetime(cleanup) {
    if (nicotine.platform !== 'ios') return;
    // One network-loop owner covers sockets and direct DNS calls, including
    // lookups started before app startup throws. No UIKit presentation belongs
    // in this adapter; use the host's existing native-resource lifetime API.
    const objc = Native.library('/usr/lib/libobjc.A.dylib');
    const type = objc.ptr.objc_getClass('NicotineIOSHost');
    if (Native.isNull(type)) throw Error('Missing iOS network lifecycle owner');
    const host = Native.objc(Native.objc(type).ptr.sharedHost());
    const callback = Native.callback.returns('i32')(0, phase => {
      try { return cleanup(phase); }
      catch (error) { console.error(error.stack || String(error)); return 0; }
    });
    host.void['registerOwner:'](callback);
    return callback;
  }
  pollCount(count) { return count; }

  nonblocking(fd) { readiness.nonblocking(this, fd, 4); }
  accept(fd) { return readiness.accept(this, fd); }
  socketError(fd) { return readiness.socketError(this, fd, 4103); }
  wouldBlock() { return [35, 36, 37, 4].includes(this.errno()); }
  ipv6Family = 30;
  multicastIPv4Byte = true;
  multicastOptions = {
    ipv4: {interface: 9, ttl: 10, loop: 11, join: 12, leave: 13},
    ipv6: {interface: 9, ttl: 10, loop: 11, join: 12, leave: 13},
  };
  reuseDatagram(fd) {
    // libuv maps UDP reuseAddr to SO_REUSEPORT on Darwin. TCP listener
    // reuse remains SO_REUSEADDR in configure().
    if (this.api.setsockopt(fd, this.socketLevel, 0x200, new Int32Array([1]).buffer, 4))
      throw Error('Cannot enable UDP port reuse');
  }

  configure(fd, listener = false) {
    const one = new Int32Array([1]).buffer;
    if (this.api.setsockopt(fd, this.socketLevel, 0x1022, one, 4)) throw Error('Cannot suppress SIGPIPE');
    if (listener && this.api.setsockopt(fd, this.socketLevel, 4, one, 4)) throw Error('Cannot configure listener');
    this.nonblocking(fd);
    this.api.fcntl.variadic(2)(fd, 2, 1); // FD_CLOEXEC
  }

  constructor() {
    super();
    this.addressOffset = 32;
    this.numericFlag = 2;
    this.socketLevel = 0xffff;
    this.receiveTimeout = 0x1006;
    this.sendTimeout = 0x1005;
    this.sendFlags = 0;
  }
}
