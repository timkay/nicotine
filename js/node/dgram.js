import { isIPv4, isIPv6 } from '../network/ip.js';
import { EventEmitter } from './events.js';
import { Buffer } from './buffer.js';
import { networkLoop } from '../network/loop.js';

export class Socket extends EventEmitter {
  constructor(options, listener) {
    super();
    this.options = typeof options === 'string' ? {type: options} : {...options};
    if (!['udp4', 'udp6'].includes(this.options.type)) throw new TypeError('Expected udp4 or udp6');
    this.loop = networkLoop();
    this.io = this.loop.io;
    this.releaseOwner = this.loop.own(() => this.close());
    this.family = this.options.type === 'udp6' ? this.io.ipv6Family : 2;
    this.state = 'new';
    this.output = [];
    this.lookups = new Set();
    this.wake = ready => this.step(ready);
    if (listener) this.on('message', listener);
  }
  resolve(address, port) {
    const request = this.loop.startResolve(address, String(port), 2);
    this.lookups.add(request);
    return request.promise.finally(() => this.lookups.delete(request));
  }
  bind(port = 0, address, callback) {
    if (this.state !== 'new') throw Error('Socket is already bound or closed');
    if (typeof port === 'object') { callback = address; address = port.address; port = port.port || 0; }
    if (typeof address === 'function') { callback = address; address = undefined; }
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new RangeError('Invalid UDP port');
    if (callback) this.once('listening', callback);
    this.state = 'binding';
    this.resolve(address || (this.family === 2 ? '0.0.0.0' : '::'), port).then(entries => {
      if (this.state !== 'binding') return;
      try {
        const target = entries.find(entry => entry.family === this.family);
        if (!target) throw Error('No matching UDP address');
        this.fd = this.io.openDatagram(this.family);
        if (this.fd === -1 || this.fd === -1n) { this.fd = undefined; throw Error('Cannot create UDP socket'); }
        this.io.configure(this.fd);
        if (this.options.reuseAddr) this.io.reuseDatagram(this.fd);
        if (this.io.api.bind(this.fd, target.address, target.address.byteLength)) throw Error('Cannot bind UDP socket');
        this.state = 'bound';
        this.watch();
        this.emit('listening');
      } catch (error) { this.close(); this.emit('error', error); }
    }, error => { if (this.state === 'binding') { this.close(); this.emit('error', error); } });
    return this;
  }
  watch() {
    if (this.state === 'bound') this.loop.watch(this.fd, true, this.output.length > 0, this.wake);
  }
  send(message, ...args) {
    let callback = typeof args.at(-1) === 'function' ? args.pop() : null;
    let bytes = Array.isArray(message) ? Buffer.concat(message.map(item => Buffer.from(item))) : Buffer.from(message);
    if (args.length >= 3 && typeof args[1] === 'number' && typeof args[2] === 'number') {
      const offset = args.shift(), length = args.shift();
      if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length < 0 || offset + length > bytes.length)
        throw new RangeError('Invalid datagram slice');
      bytes = Buffer.from(bytes.subarray(offset, offset + length));
    }
    const port = args.shift(), address = args.shift() || (this.family === 2 ? '127.0.0.1' : '::1');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError('Invalid UDP port');
    if (this.state === 'closed') throw Error('Socket is closed');
    const queue = () => {
      if (this.state === 'closed') { callback?.(Error('Socket closed before send')); return; }
      this.resolve(address, port).then(entries => {
        if (this.state === 'closed') { callback?.(Error('Socket closed before send')); return; }
        const target = entries.find(entry => entry.family === this.family);
        if (!target) { const error = Error('No matching UDP destination'); if (callback) callback(error); else this.emit('error', error); return; }
        this.output.push({bytes, address: target.address, callback}); this.watch();
      }, error => { if (callback) callback(error); else if (this.state !== 'closed') this.emit('error', error); });
    };
    if (this.state === 'new') this.bind();
    if (this.state === 'binding') this.once('listening', queue);
    else this.loop.defer(queue);
  }
  step(ready) {
    if (this.state !== 'bound') return;
    if (ready.writable) {
      // Bound work per turn so a busy UDP socket cannot monopolize the loop.
      for (let count = 0; count < 32 && this.output.length; count++) {
        const item = this.output[0], written = this.io.sendDatagram(this.fd, item.bytes, item.address);
        if (written < 0 && this.io.wouldBlock()) break;
        this.output.shift();
        const error = written !== item.bytes.length ? Error('UDP send failed') : null;
        if (item.callback) item.callback(error, written);
        else if (error) this.emit('error', error);
        if (this.state !== 'bound') return;
      }
    }
    if (ready.readable) {
      const bytes = new ArrayBuffer(65536), address = new ArrayBuffer(128);
      for (let count = 0; count < 32 && this.state === 'bound'; count++) {
        const length = new Int32Array([128]);
        const received = this.io.receiveDatagram(this.fd, bytes, address, length.buffer);
        if (received < 0) {
          if (!this.io.wouldBlock()) this.emit('error', Error('UDP receive failed'));
          break;
        }
        this.emit('message', Buffer.from(new Uint8Array(bytes, 0, received)),
          {...this.io.describeAddress(address, length[0]), size: received});
      }
    }
    this.watch();
  }
  _multicastOption(name, bytes) {
    if (this.state !== 'bound') throw Error('Socket is not bound');
    this.io.multicastOption(this.fd, this.family, name, bytes);
  }
  _ipv4Bytes(address) {
    if (!isIPv4(address)) throw new TypeError('Expected an IPv4 address');
    return new Uint8Array(address.split('.').map(Number));
  }
  _ipv6Index(networkInterface = '::') {
    // Node/libuv uses the address's scope suffix as the interface index;
    // a bare IPv6 address leaves interface choice to the operating system.
    if (!isIPv6(networkInterface)) throw TypeError('Expected an IPv6 address with an optional interface scope');
    const zone = networkInterface.split('%')[1];
    if (zone === undefined) return 0;
    if (/^\d+$/.test(zone)) {
      const index = Number(zone);
      if (!Number.isInteger(index) || index > 0xffffffff) throw RangeError('Invalid interface index');
      return index;
    }
    const index = this.io.interfaceIndex(zone);
    if (!index) throw Error('Unknown network interface: ' + zone);
    return index;
  }
  _membership(address, networkInterface) {
    if (this.family === 2) {
      const membership = new Uint8Array(8);
      membership.set(this._ipv4Bytes(address));
      membership.set(this._ipv4Bytes(networkInterface ?? '0.0.0.0'), 4);
      return membership;
    }
    if (!isIPv6(address)) throw TypeError('Expected an IPv6 multicast address');
    const membership = new Uint8Array(20);
    membership.set(this.io.ipv6Bytes(address.split('%')[0]));
    new DataView(membership.buffer).setUint32(16, this._ipv6Index(networkInterface), true);
    return membership;
  }
  addMembership(address, networkInterface) {
    this._multicastOption('join', this._membership(address, networkInterface));
  }
  dropMembership(address, networkInterface) {
    this._multicastOption('leave', this._membership(address, networkInterface));
  }
  setMulticastInterface(address) {
    const bytes = this.family === 2 ? this._ipv4Bytes(address) : new Uint32Array([this._ipv6Index(address)]);
    this._multicastOption('interface', bytes);
  }
  setMulticastTTL(value) {
    if (!Number.isInteger(value) || value < 0 || value > 255) throw new RangeError('Invalid multicast TTL');
    this._multicastOption('ttl', this.io.multicastScalar(this.family, value));
    return value;
  }
  setMulticastLoopback(value) {
    this._multicastOption('loop', this.io.multicastScalar(this.family, value ? 1 : 0));
    return !!value;
  }
  address() {
    if (this.state !== 'bound') throw Error('Socket is not bound');
    const address = new ArrayBuffer(128), length = new Int32Array([128]);
    if (this.io.api.getsockname(this.fd, address, length.buffer)) throw Error('Cannot inspect UDP address');
    return this.io.describeAddress(address, length[0]);
  }
  close(callback) {
    if (this.state === 'closed') throw Error('Socket is closed');
    if (callback) this.once('close', callback);
    this.state = 'closed';
    for (const request of this.lookups) request.cancel();
    this.releaseOwner();
    if (this.fd !== undefined) { this.loop.remove(this.fd); this.io.closeSocket(this.fd); this.fd = undefined; }
    const pending = this.output.splice(0);
    this.loop.defer(() => {
      for (const item of pending) item.callback?.(Error('Socket closed before send'));
      this.emit('close');
    });
    return this;
  }
}
export function createSocket(options, listener) { return new Socket(options, listener); }
export default {Socket, createSocket};
