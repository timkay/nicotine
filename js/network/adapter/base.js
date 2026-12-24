import { isIP } from '../ip.js';
import { ConsoleIO } from '../../nicotine/console-io.js';
import { bytesOf } from '../../bytes.js';

// Shared resolver traversal and stream behavior; subclasses supply ABI details.
export class NetworkAdapter extends ConsoleIO {
  constructor() { super(); this.api = this.libc; }

  setSocketOption(fd, level, option, value, description) {
    if (this.api.setsockopt(fd, level, option, new Int32Array([value]).buffer, 4))
      throw Error('Cannot configure TCP ' + description);
  }

  setNoDelay(fd, enable) { this.setSocketOption(fd, 6, 1, enable ? 1 : 0, 'no-delay'); }

  multicastOption(fd, family, name, bytes) {
    const options = this.multicastOptions[family === 2 ? 'ipv4' : 'ipv6'];
    if (this.api.setsockopt(fd, family === 2 ? 0 : 41, options[name], bytes.buffer, bytes.byteLength))
      throw Error('Cannot set multicast ' + name);
  }

  multicastScalar(family, value) {
    return family === 2 && this.multicastIPv4Byte ? new Uint8Array([value]) : new Int32Array([value]);
  }

  ipv6Bytes(address) {
    const bytes = new Uint8Array(16);
    if (this.api.inet_pton(this.ipv6Family, address, bytes.buffer) !== 1) throw TypeError('Invalid IPv6 address');
    return bytes;
  }

  interfaceIndex(name) { return this.api.u32.if_nametoindex(name); }

  copy(pointer, length) {
    const buffer = new ArrayBuffer(length);
    this.libc.ptr.memcpy(buffer, pointer, BigInt(length));
    return buffer;
  }

  resolve(host, service = null, socketType = 1, flags = 0) {
    const hints = new ArrayBuffer(48);
    new DataView(hints).setInt32(0, flags, true);
    new DataView(hints).setInt32(8, socketType, true); // SOCK_STREAM=1, SOCK_DGRAM=2.
    const head = new BigUint64Array(1);
    const status = this.api.getaddrinfo(host, service, hints, head.buffer);
    if (status) throw Error('Cannot resolve ' + host + ' (resolver status ' + status + ')');
    try { return this.readAddresses(head[0]); }
    finally { this.api.void.freeaddrinfo(Native.pointer(head[0])); }
  }

  readAddresses(head, nextOffset = 40, structureSize = 48) {
    const result = [];
    let address = head;
    while (address) {
      const data = new DataView(this.copy(Native.pointer(address), structureSize));
      const family = data.getInt32(4, true), length = data.getUint32(16, true);
      if (length > 256) throw Error('Invalid resolver address');
      const pointer = Native.pointer(data.getBigUint64(this.addressOffset, true));
      const socketAddress = this.copy(pointer, length);
      result.push({family, address: socketAddress, name: this.describeAddress(socketAddress, length).address});
      address = data.getBigUint64(nextOffset, true);
    }
    return result;
  }

  describeAddress(address, length) {
    const text = new Uint8Array(1025), service = new Uint8Array(16);
    const numericService = nicotine.platform === 'linux' ? 2 : 8;
    if (this.api.getnameinfo(address, length, text.buffer, text.length,
      service.buffer, service.length, this.numericFlag | numericService)) throw Error('Cannot format socket address');
    const string = bytes => String.fromCharCode(...bytes.subarray(0, bytes.indexOf(0)));
    return {address: string(text), port: Number(string(service)), family: length > 16 ? 'IPv6' : 'IPv4'};
  }

  connect(host, port) {
    const entries = this.resolve(host, String(port), 1, isIP(host) ? 4 : 0);
    return this.connectAddresses(entries, host + ':' + port);
  }

  // Callers with an event loop resolve asynchronously before entering this
  // existing synchronous stream path. No second hostname lookup is performed.
  connectAddresses(entries, destination) {
    for (const entry of entries) {
      const fd = this.openSocket(entry.family);
      if (fd === -1 || fd === -1n) continue;
      const timeout = this.socketTimeout();
      if (this.api.setsockopt(fd, this.socketLevel, this.receiveTimeout, timeout, timeout.byteLength) ||
          this.api.setsockopt(fd, this.socketLevel, this.sendTimeout, timeout, timeout.byteLength) ||
          this.api.connect(fd, entry.address, entry.address.byteLength)) {
        this.closeSocket(fd);
        continue;
      }
      const adapter = this;
      return {
        handle: fd, // Borrowed by TLS; this stream remains responsible for closing it.
        read(size = 65536) {
          const buffer = new ArrayBuffer(size), count = adapter.receive(fd, buffer);
          if (count < 0) throw Error('Socket read failed or timed out');
          return new Uint8Array(buffer, 0, count);
        },
        write(value) {
          const bytes = typeof value === 'string' ? bytesOf(value) : value;
          for (let offset = 0; offset < bytes.length;) {
            const count = adapter.send(fd, bytes.subarray(offset));
            if (count <= 0) throw Error('Socket write failed');
            offset += count;
          }
        },
        close() { adapter.closeSocket(fd); },
      };
    }
    throw Error('Cannot connect to ' + destination);
  }
}
