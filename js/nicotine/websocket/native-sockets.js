import { SocketEvents } from './adapter.js';
import { memoryReader } from '../text.js';

export class NativeSockets {
  constructor(wake) {
    this.platform = nicotine.platform;
    this.windows = this.platform === 'windows';
    this.mac = ['macos', 'ios'].includes(this.platform); // Darwin socket ABI
    const posix = this.mac ? '/usr/lib/libSystem.B.dylib' : this.platform === 'android' ? 'libc.so' : 'libc.so.6';
    this.api = Native.library(this.windows ? 'ws2_32.dll' : posix);
    this.libc = Native.library(this.windows ? 'msvcrt.dll' : posix);
    if (this.windows && this.api.WSAStartup(0x0202, new ArrayBuffer(512))) throw Error('Cannot initialize Winsock');
    // Resolve the accessor before a failed call can leave a pending OS error.
    this.error();
    this.events = new SocketEvents(wake);
  }
  watchSockets() { this.bridge?.watch(); }
  invalidSocket(socket) { return this.windows ? socket === 0xffffffffffffffffn : socket < 0; }
  socket(kind) {
    const socket = this.windows ? this.api.u64.socket(2, kind, 0) : this.api.socket(2, kind, 0);
    if (this.invalidSocket(socket)) throw Error('Cannot create socket');
    this.configureSocket(socket, kind);
    return socket;
  }
  configureSocket(socket, kind) {
    const enabled = new Uint32Array([1]);
    if (!this.windows && socket >= 1024) { this.closeSocket(socket); throw Error('Too many open descriptors'); }
    const result = this.windows
      ? this.api.ioctlsocket(socket, -2147195266, enabled.buffer) // FIONBIO, 32-bit command
      : this.api.ioctl.variadic(2)(socket, this.mac ? 0x8004667en : 0x5421n, enabled.buffer);
    if (result) { this.closeSocket(socket); throw Error('Cannot make socket nonblocking'); }
    if (this.mac) this.api.setsockopt(socket, 65535, 0x1022, enabled.buffer, 4); // SO_NOSIGPIPE
    // Small input packets should leave immediately instead of waiting for TCP
    // to accumulate more data. TCP_NODELAY is option 1 on all three platforms.
    if (kind === 1 && this.api.setsockopt(socket, 6, 1, enabled.buffer, 4)) {
      this.closeSocket(socket); throw Error('Cannot enable immediate TCP writes');
    }
  }
  error() {
    if (this.windows) return this.api.WSAGetLastError();
    const pointer = this.mac ? this.api.ptr.__error() : this.platform === 'android' ? this.api.ptr.__errno() : this.api.ptr.__errno_location();
    const value = this.errorValue ??= new Int32Array(1);
    this.libc.ptr.memcpy(value.buffer, pointer, 4n);
    return value[0];
  }
  pending(error) { return this.windows ? error === 10035 : this.mac ? [35, 36].includes(error) : [11, 115].includes(error); }
  interrupted(error) { return error === (this.windows ? 10004 : 4); }
  closeSocket(socket) {
    this.events?.remove(socket);
    this.windows ? this.api.closesocket(socket) : this.api.close(socket);
  }
  address(host, port, kind) {
    if (typeof host !== 'string' || !host || host.length > 253 || /[\s\0]/.test(host)) throw Error('Invalid host');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid port');
    const hints = new Int32Array(12); hints[1] = 2; hints[2] = kind;
    const result = new BigUint64Array(1);
    if (this.api.getaddrinfo(host, String(port), hints.buffer, result.buffer)) throw Error('Cannot resolve ' + host);
    const info = Native.pointer(result[0]);
    try {
      const fields = new DataView(memoryReader(this.libc)(info, 48));
      // On these 64-bit platforms only glibc puts ai_addr before ai_canonname.
      // Android Bionic puts ai_canonname first, like Darwin and Winsock.
      const addressOffset = this.platform === 'linux' ? 24 : 32;
      return memoryReader(this.libc)(Native.pointer(fields.getBigUint64(addressOffset, true)), 16);
    } finally { this.api.void.freeaddrinfo(info); }
  }
  flush(channel, deadline) {
    const socket = channel.socket;
    while (channel.queue.length && Date.now() < deadline) {
      const item = channel.queue[0], bytes = item.data;
      const offset = item.offset || 0, remaining = bytes.length - offset;
      const pointer = Native.pointer(Native.address(bytes.buffer) + BigInt(bytes.byteOffset + offset));
      const count = Number(channel.udp
        ? (this.windows ? this.api : this.api.i64).sendto(socket, pointer, this.windows ? remaining : BigInt(remaining), 0, channel.address, 16)
        : (this.windows ? this.api : this.api.i64).send(socket, pointer, this.windows ? remaining : BigInt(remaining), ['linux','android'].includes(this.platform) ? 0x4000 : 0));
      if (count < 0) {
        const code = this.error();
        // No bytes were transferred. Retain the queue for the next readiness
        // notification instead of treating a signal interruption as a failure.
        if (this.pending(code) || this.interrupted(code)) break;
        throw Error('Network write failed (socket error ' + code + ')');
      }
      if (!count) throw Error('Network write stopped');
      if (count < remaining) item.offset = offset + count;
      else {
        channel.queue.shift();
        this.written?.(channel, item);
        item.release?.(bytes.buffer);
      }
    }
  }
  ready(socket) {
    const set = new ArrayBuffer(this.windows ? 520 : 128), view = new DataView(set);
    if (this.windows) { view.setUint32(0, 1, true); view.setBigUint64(8, socket, true); }
    else new Uint32Array(set)[socket >>> 5] |= 1 << (socket & 31);
    return this.api.select(this.windows ? 0 : socket + 1, null, set, null, new ArrayBuffer(16)) > 0;
  }
  receive(socket, buffer, length, offset = 0) {
    const pointer = Native.pointer(Native.address(buffer) + BigInt(offset));
    const received = Number((this.windows ? this.api : this.api.i64).recv(socket, pointer, this.windows ? length : BigInt(length), 0));
    if (received < 0) {
      const code = this.error();
      if (!this.pending(code) && !this.interrupted(code)) throw Error('Network read failed (socket error ' + code + ')');
    }
    return received;
  }
}
