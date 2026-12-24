import { NetworkAdapter } from './base.js';
import { bytePointer } from '../../byte-pointer.js';
import { networkInterfaces } from '../interfaces-posix.js';

export class PosixNetworkAdapter extends NetworkAdapter {
  networkInterfaces() { return networkInterfaces(this); }
  setKeepAlive(fd, enable, delaySeconds) {
    this.setSocketOption(fd, this.socketLevel, nicotine.platform === 'linux' ? 9 : 8,
      enable ? 1 : 0, 'keepalive');
    if (!enable || !delaySeconds) return;
    this.setSocketOption(fd, 6, nicotine.platform === 'linux' ? 4 : 0x10,
      delaySeconds, 'keepalive delay');
    // Match Node's probe interval/count when setting an initial delay.
    this.setSocketOption(fd, 6, nicotine.platform === 'linux' ? 5 : 0x101, 1, 'keepalive interval');
    this.setSocketOption(fd, 6, nicotine.platform === 'linux' ? 6 : 0x102, 10, 'keepalive count');
  }

  openSocket(family) { return this.api.socket(family, 1, 6); }
  reuseDatagram(fd) {
    if (this.api.setsockopt(fd, this.socketLevel, nicotine.platform === 'linux' ? 2 : 4, new Int32Array([1]).buffer, 4))
      throw Error('Cannot enable UDP address reuse');
  }

  openDatagram(family) { return this.api.socket(family, 2, 17); }
  receiveDatagram(fd, buffer, address, length) {
    return Number(this.api.i64.recvfrom(fd, buffer, BigInt(buffer.byteLength), 0, address, length));
  }
  sendDatagram(fd, bytes, address) {
    return Number(this.api.i64.sendto(fd, bytes.buffer, BigInt(bytes.length), this.sendFlags, address, address.byteLength));
  }

  socketTimeout() { return new BigInt64Array([10n, 0n]).buffer; }
  closeSocket(fd) { this.libc.close(fd); }
  receive(fd, buffer) { return Number(this.api.i64.recv(fd, buffer, BigInt(buffer.byteLength), 0)); }
  send(fd, bytes) { return Number(this.api.i64.send(fd, bytePointer(bytes), BigInt(bytes.length), this.sendFlags)); }
  poll(entries, milliseconds) {
    const buffer = new ArrayBuffer(entries.length * 8), fields = new DataView(buffer);
    entries.forEach((entry, i) => {
      fields.setInt32(i * 8, entry.fd, true);
      fields.setInt16(i * 8 + 4, (entry.read ? 1 : 0) | (entry.write ? 4 : 0), true);
    });
    const count = this.api.poll(buffer, this.pollCount(entries.length), milliseconds);
    if (count < 0 && this.errno() !== 4) throw Error('Socket poll failed');
    return entries.map((entry, i) => {
      const flags = fields.getInt16(i * 8 + 6, true);
      return {...entry, readable: !!(flags & (1 | 8 | 16 | 32)), writable: !!(flags & (4 | 8 | 16 | 32))};
    });
  }
  shutdownWrite(fd) { this.api.shutdown(fd, 1); }
  close() {} // POSIX has no process-wide socket initialization to undo.
}
