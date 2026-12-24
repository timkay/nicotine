import { orderAddresses, getDefaultResultOrder } from './dns-order.js';
import { BlockList } from './block-list.js';
import { isIP, isIPv4, isIPv6 } from '../network/ip.js';
import { Socket, connect, createConnection, socketOptions, socketAddress } from './net-socket.js';
import { EventEmitter } from './events.js';
import { networkLoop } from '../network/loop.js';

export { BlockList, isIP, isIPv4, isIPv6, Socket, connect, createConnection };

export class Server extends EventEmitter {
  constructor(options = {}, listener) {
    super();
    if (typeof options === 'function') { listener = options; options = {}; }
    this.options = options; this.loop = options.loop || networkLoop(); this.io = this.loop.io;
    this.connections = new Set(); this.listening = false;
    if (listener) this.on('connection', listener);
  }
  listen(port, host, callback) {
    const options = socketOptions(port, host);
    const listener = typeof host === 'function' ? host : callback;
    if (listener) this.once('listening', listener);
    if (this.fd !== undefined || this.lookupToken) throw Error('Server is already listening');
    this.releaseOwner = this.loop.own(() => this.close());
    const token = this.lookupToken = {};
    const order = getDefaultResultOrder();
    this.lookup = this.loop.startResolve(options.host || '0.0.0.0', String(options.port));
    this.lookup.promise.then(addresses => {
      if (this.lookupToken !== token) return;
      this.lookupToken = null;
      try {
        if (this.fd !== undefined) throw Error('Server is already listening');
        const address = orderAddresses(addresses, order)[0];
        if (!address) throw Error('No TCP listen address');
        const fd = this.io.openSocket(address.family);
        if (fd === -1 || fd === -1n) throw Error('Cannot create listener');
        this.fd = fd; this.io.configure(fd, true);
        if (this.io.api.bind(fd, address.address, address.address.byteLength) || this.io.api.listen(fd, options.backlog || 128))
          throw Error('Cannot bind/listen TCP socket');
        this.listening = true;
        this.loop.watch(fd, true, false, () => this._accept());
        this.emit('listening');
      } catch (error) { this.close(); if (!this.emit('error', error)) throw error; }
    }, error => {
      if (this.lookupToken !== token) return;
      this.lookupToken = null;
      this.close(); this.emit('error', error);
    });
    return this;
  }
  _accept() {
    try {
      for (let turn = 0; turn < 16 && this.listening; turn++) {
        const fd = this.io.accept(this.fd);
        if (fd === -1 || fd === -1n) {
          if (this.io.wouldBlock()) break;
          throw Error('TCP accept failed');
        }
        const socket = new Socket({...this.options, loop: this.loop})._adopt(fd);
        this.connections.add(socket);
        socket.once('close', () => { this.connections.delete(socket); this._closed(); });
        this.emit('connection', socket);
      }
    } catch (error) { if (!this.emit('error', error)) throw error; }
  }
  address() { return socketAddress(this.io, this.fd); }
  close(callback) {
    this.lookupToken = null;
    this.lookup?.cancel();
    this.releaseOwner?.();
    if (callback) this.once('close', callback);
    if (this.fd !== undefined) { this.loop.remove(this.fd); this.io.closeSocket(this.fd); this.fd = undefined; }
    this.listening = false; this.closing = true; this._closed();
    return this;
  }
  _closed() {
    if (this.closing && !this.connections.size) { this.closing = false; this.loop.defer(() => this.emit('close')); }
  }
}

export function createServer(options, callback) { return new Server(options, callback); }
export default {BlockList, isIP, isIPv4, isIPv6, Socket, Server, connect, createConnection, createServer};
