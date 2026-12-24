import { ReverseResolver } from './reverse-linux.js';
import { startLookup } from './resolver-linux.js';
import { startGetentLookup } from './resolver-getent-linux.js';
import * as readiness from './readiness-posix.js';
import { PosixNetworkAdapter } from './posix.js';

export class Adapter extends PosixNetworkAdapter {
  startLookup(host, service, socketType) {
    this.lookup ??= Native.isNull(this.api.ptr.dlsym(null, 'getaddrinfo_a'))
      ? startGetentLookup : startLookup;
    return this.lookup(this, host, service, socketType);
  }
  startReverseLookup(address) {
    this.reverseResolver ??= new ReverseResolver();
    return this.reverseResolver.start(address);
  }
  close() { this.reverseResolver?.close(); }
  pollCount(count) { return BigInt(count); }

  nonblocking(fd) { readiness.nonblocking(this, fd, 2048); }
  accept(fd) { return readiness.accept(this, fd); }
  socketError(fd) { return readiness.socketError(this, fd, 4); }
  wouldBlock() { return [11, 115, 114, 4].includes(this.errno()); }
  ipv6Family = 10;
  multicastIPv4Byte = true;
  multicastOptions = {
    ipv4: {interface: 32, ttl: 33, loop: 34, join: 35, leave: 36},
    ipv6: {interface: 17, ttl: 18, loop: 19, join: 20, leave: 21},
  };
  configure(fd, listener = false) {
    const one = new Int32Array([1]).buffer;
    if (listener && this.api.setsockopt(fd, this.socketLevel, 2, one, 4)) throw Error('Cannot configure listener');
    this.nonblocking(fd);
    this.api.fcntl.variadic(2)(fd, 2, 1); // FD_CLOEXEC
  }

  constructor() {
    super();
    this.addressOffset = 24;
    this.numericFlag = 1;
    this.socketLevel = 1;
    this.receiveTimeout = 20;
    this.sendTimeout = 21;
    this.sendFlags = 0x4000;
  }
}
