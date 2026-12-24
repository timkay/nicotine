import { startLookup } from './resolver-win.js';
import { NetworkAdapter } from './base.js';
import { bytePointer } from '../../byte-pointer.js';
import { networkInterfaces, windowsDnsServers } from '../interfaces-windows.js';

export { windowsDnsServers as systemDnsServers };

export class Adapter extends NetworkAdapter {
  networkInterfaces() { return networkInterfaces(); }
  startLookup(host, service, socketType) { return startLookup(this, host, service, socketType); }
  constructor() {
    super();
    this.api = Native.library('ws2_32.dll');
    if (this.api.WSAStartup(0x202, new ArrayBuffer(512))) throw Error('Cannot initialize Winsock');
    this.addressOffset = 32;
    this.numericFlag = 2;
    this.socketLevel = 0xffff;
    this.receiveTimeout = 0x1006;
    this.sendTimeout = 0x1005;
  }

  ipv6Family = 23;
  multicastIPv4Byte = false;
  multicastOptions = {
    ipv4: {interface: 9, ttl: 10, loop: 11, join: 12, leave: 13},
    ipv6: {interface: 9, ttl: 10, loop: 11, join: 12, leave: 13},
  };
  interfaceIndex(name) { return Native.library('iphlpapi.dll').u32.if_nametoindex(name); }
  setKeepAlive(fd, enable, delaySeconds) {
    this.setSocketOption(fd, this.socketLevel, 8, enable ? 1 : 0, 'keepalive');
    if (!enable || !delaySeconds) return;
    // SIO_KEEPALIVE_VALS takes three DWORDs: enabled, idle ms, interval ms.
    const values = new Uint32Array([1, delaySeconds * 1000, 1000]);
    if (this.api.WSAIoctl(fd, -1744830460, values.buffer, values.byteLength,
      null, 0, new Uint32Array(1).buffer, null, null))
      throw Error('Cannot configure TCP keepalive delay/interval');
  }
  nonblocking(fd) {
    if (this.api.ioctlsocket(fd, -2147195266, new Uint32Array([1]).buffer)) throw Error('Cannot make socket nonblocking');
  }
  configure(fd, listener = false) {
    if (listener && this.api.setsockopt(fd, this.socketLevel, -5, new Int32Array([1]).buffer, 4)) throw Error('Cannot configure listener');
    this.nonblocking(fd);
    this.kernel.SetHandleInformation(fd, 1, 0); // Do not inherit sockets into children.
  }
  accept(fd) { return this.api.i64.accept(fd, null, null); }
  socketError(fd) {
    const value = new Int32Array(1), length = new Int32Array([4]);
    if (this.api.getsockopt(fd, this.socketLevel, 0x1007, value.buffer, length.buffer)) throw Error('Cannot read socket error');
    return value[0];
  }
  wouldBlock() { return [10035, 10036, 10037, 10004].includes(this.api.WSAGetLastError()); }
  poll(entries, milliseconds) {
    const buffer = new ArrayBuffer(entries.length * 16), fields = new DataView(buffer);
    entries.forEach((entry, i) => {
      fields.setBigInt64(i * 16, entry.fd, true);
      fields.setInt16(i * 16 + 8, (entry.read ? 0x100 : 0) | (entry.write ? 0x10 : 0), true);
    });
    if (!entries.length) { this.kernel.void.Sleep(milliseconds); return []; }
    if (this.api.WSAPoll(buffer, entries.length, milliseconds) < 0) throw Error('Socket poll failed');
    return entries.map((entry, i) => {
      const flags = fields.getInt16(i * 16 + 10, true);
      return {...entry, readable: !!(flags & (0x100 | 1 | 2 | 4)), writable: !!(flags & (0x10 | 1 | 2 | 4))};
    });
  }
  shutdownWrite(fd) { this.api.shutdown(fd, 1); }
  openSocket(family) { return this.api.i64.socket(family, 1, 6); }
  reuseDatagram(fd) {
    if (this.api.setsockopt(fd, this.socketLevel, 4, new Int32Array([1]).buffer, 4))
      throw Error('Cannot enable UDP address reuse');
  }

  openDatagram(family) { return this.api.i64.socket(family, 2, 17); }
  receiveDatagram(fd, buffer, address, length) {
    return this.api.recvfrom(fd, buffer, buffer.byteLength, 0, address, length);
  }
  sendDatagram(fd, bytes, address) {
    return this.api.sendto(fd, bytes.buffer, bytes.length, 0, address, address.byteLength);
  }

  socketTimeout() { return new Int32Array([10000]).buffer; }
  closeSocket(fd) { this.api.closesocket(fd); }
  receive(fd, buffer) { return this.api.recv(fd, buffer, buffer.byteLength, 0); }
  send(fd, bytes) { return this.api.send(fd, bytePointer(bytes), bytes.length, 0); }
  close() { this.api.WSACleanup(); }
}
