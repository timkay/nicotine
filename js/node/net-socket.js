import { orderAddresses, getDefaultResultOrder } from './dns-order.js';
import { SocketStream } from './socket-stream.js';
import { Buffer } from './buffer.js';
import { asBytes } from './data.js';
import { networkLoop } from '../network/loop.js';
import { AsyncResource } from './async-hooks.js';

export function socketOptions(port, host) {
  const options = typeof port === 'object' ? {...port} : {port, host: typeof host === 'string' ? host : undefined};
  if (typeof options.port === 'string' && options.port.trim() !== '') options.port = Number(options.port);
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) throw Error('Invalid TCP port');
  return options;
}

export class Socket extends SocketStream {
  constructor(options = {}) {
    super(options);
    this.loop = options.loop || networkLoop();
    this.io = this.loop.io;
    this.releaseOwner = this.loop.own(() => this.destroy());
    this.allowHalfOpen = !!options.allowHalfOpen;
    this.destroyed = false;
    this.connecting = false;
    this._noDelay = options.noDelay;
    this._keepAlive = options.keepAlive;
    this._keepAliveDelay = options.keepAliveInitialDelay || 0;
    this._read = () => this._watch();
    const resource = new AsyncResource('TCPWRAP');
    this._wake = resource.bind(event => this._step(event));
  }
  connect(port, host, callback) {
    const options = socketOptions(port, host);
    const listener = typeof host === 'function' ? host : callback;
    if (listener) this.once('connect', listener);
    if (this.fd !== undefined || this.destroyed || this.connecting) throw Error('Socket already connected or destroyed');
    if (options.noDelay !== undefined) this._noDelay = options.noDelay;
    if (options.keepAlive !== undefined) this._keepAlive = options.keepAlive;
    if (options.keepAliveInitialDelay !== undefined) this._keepAliveDelay = options.keepAliveInitialDelay;
    this.connecting = true;
    const order = getDefaultResultOrder();
    this.lookup = this.loop.startResolve(options.host || 'localhost', String(options.port));
    this.lookup.promise.then(addresses => {
      if (this.destroyed) return;
      try {
        if (!addresses.length) throw Error('Host has no TCP address');
        this.addresses = orderAddresses(addresses, order);
        this._tryAddress();
      } catch (error) { this.destroy(error); }
    }, error => { if (!this.destroyed) this.destroy(error); });
    return this;
  }
  _tryAddress() {
    while (this.addresses.length) {
      const address = this.addresses.shift();
      this.fd = this.io.openSocket(address.family);
      if (this.fd === -1 || this.fd === -1n) { this.fd = undefined; continue; }
      this.io.configure(this.fd);
      const result = this.io.api.connect(this.fd, address.address, address.address.byteLength);
      if (!result) { this._connected(); return; }
      if (this.io.wouldBlock()) { this._watch(); return; }
      this._closeHandle();
    }
    throw Error('Cannot connect to TCP host');
  }
  _adopt(fd) {
    this.fd = fd;
    try { this.io.configure(fd); this._configureOptions(); this._watch(); }
    catch (error) { this._closeHandle(); throw error; }
    return this;
  }
  _configureOptions() {
    if (this._noDelay !== undefined) this.setNoDelay(this._noDelay);
    if (this._keepAlive !== undefined) this.setKeepAlive(this._keepAlive, this._keepAliveDelay);
  }
  _connected() {
    this.connecting = false;
    this._configureOptions();
    this.emit('connect');
    this.emit('ready');
    this._watch();
  }
  _resumeWrites() { this._watch(); }
  _watch() {
    if (this.destroyed || this.fd === undefined) return;
    const read = !this._ended && !this._paused && this._queued < this.highWaterMark;
    const write = !this.writableCorked && (this.output.length > 0 || (this.writableEnded && !this.writableFinished));
    this.loop.watch(this.fd, read, this.connecting || write, this._wake);
  }
  on(name, callback) {
    super.on(name, callback);
    if (name === 'data') this.loop.defer(() => this.resume());
    return this;
  }
  pause() { super.pause(); this._watch(); return this; }
  resume() { super.resume(); this._watch(); return this; }
  read() { const value = super.read(); this._watch(); return value; }
  write(value, encoding, callback) {
    if (typeof encoding === 'function') callback = encoding;
    if (this.writableEnded || this.destroyed) throw Error('Write after socket end');
    const bytes = typeof value === 'string' ? Buffer.from(value, typeof encoding === 'string' ? encoding : 'utf8') : asBytes(value).slice();
    this.output.push({bytes, offset: 0, callback});
    this.writableLength += bytes.length;
    const available = this.writableLength < this.writableHighWaterMark;
    if (!available) this.needDrain = true;
    this._watch();
    return available;
  }
  end(value, encoding, callback) {
    if (typeof value === 'function') { callback = value; value = undefined; }
    if (typeof encoding === 'function') callback = encoding;
    if (callback) this.once('finish', callback);
    if (this.writableEnded) return this;
    if (value !== undefined) this.write(value, encoding);
    this.writableEnded = true;
    this.writableCorked = 0;
    this._watch();
    return this;
  }
  _step(event) {
    if (this.destroyed) return;
    let blocked = false;
    try {
      if (this.connecting) {
        if (this.io.socketError(this.fd)) { this._closeHandle(); this._tryAddress(); return; }
        this._connected();
      }
      if (event.writable && !this.writableCorked) {
        for (let turn = 0; turn < 16 && this.output.length && !this.destroyed && !this.writableCorked; turn++) {
          const item = this.output[0];
          if (item.offset < item.bytes.length) {
            const chunk = item.bytes.subarray(item.offset, item.offset + 65536);
            const count = this.io.send(this.fd, chunk);
            if (count < 0 && this.io.wouldBlock()) { blocked = true; break; }
            if (count <= 0) throw Error('TCP write failed');
            this._refreshTimeout();
            item.offset += count; this.writableLength -= count;
          }
          if (item.offset === item.bytes.length) { this.output.shift(); item.callback?.(); }
        }
        if (!this.output.length && this.needDrain) { this.needDrain = false; this.emit('drain'); }
        if (!this.output.length && this.writableEnded && !this.writableFinished && !this.destroyed) {
          this.io.shutdownWrite(this.fd); this.writableFinished = true; this.emit('finish');
          this.writable = false;
          if (this._ended) this._closeAfterRead();
        }
      }
      if (event.readable) {
        for (let turn = 0; turn < 16 && !this.destroyed && !this._ended && !this._paused && this._queued < this.highWaterMark; turn++) {
          const storage = new ArrayBuffer(65536);
          const count = this.io.receive(this.fd, storage);
          if (count < 0 && this.io.wouldBlock()) break;
          if (count < 0) throw Error('TCP read failed');
          if (!count) {
            this.push(null);
            if (!this.allowHalfOpen) this.end();
            if (this.writableFinished) this._closeAfterRead();
            break;
          }
          this._refreshTimeout();
          const bytes = count === storage.byteLength ? storage : storage.transfer(count);
          if (!this.push(Buffer.from(bytes))) break;
        }
      }
    } catch (error) { this.destroy(error); }
    this._watch();
    // A drain handler may queue another write after the bounded flush. Windows
    // FD_WRITE is edge-triggered and will not fire again until send would-block.
    if (!this.destroyed && event.writable && !blocked && !this.writableCorked && this.output.length) {
      this.loop.defer(() => this._step({readable:false, writable:true}));
    }
  }
  _closeHandle() {
    if (this.fd === undefined) return;
    this.loop.remove(this.fd); this.io.closeSocket(this.fd); this.fd = undefined;
  }
  _closeAfterRead() {
    // Both transport halves have ended. Observe an empty EOF even when the
    // application never attached a data consumer; preserve any buffered data.
    if (this._ended && !this._queued && !this.readableEnded) this.read(0);
    if (this.readableEnded) this.destroy();
    else if (!this._closingAfterRead) {
      this._closingAfterRead = true;
      this.once('end', () => this.destroy());
    }
  }
  destroy(error) {
    if (this.destroyed) return this;
    this.destroyed = true; this.connecting = false;
    this.lookup?.cancel();
    this.releaseOwner();
    if (this._timeoutTimer !== undefined) clearTimeout(this._timeoutTimer);
    this.errored = error || null;
    this.readable = this.writable = false;
    this._closeHandle(); this.output = []; this.writableLength = 0;
    this.loop.defer(() => {
      try { if (error && !this.emit('error', error)) throw error; }
      finally { this.closed = true; this.emit('close', !!error); }
    });
    return this;
  }
  setTimeout(milliseconds, callback) {
    if (typeof milliseconds !== 'number' || !Number.isFinite(milliseconds) || milliseconds < 0)
      throw new RangeError('Socket timeout must be a nonnegative finite number');
    this.timeout = milliseconds;
    if (callback) {
      if (milliseconds) this.once('timeout', callback);
      else this.removeListener('timeout', callback);
    }
    this._refreshTimeout();
    return this;
  }
  _refreshTimeout() {
    if (this._timeoutTimer !== undefined) clearTimeout(this._timeoutTimer);
    this._timeoutTimer = undefined;
    if (!this.timeout || this.destroyed) return;
    this._timeoutTimer = setTimeout(() => { this._timeoutTimer = undefined; this.emit('timeout'); }, this.timeout);
    this._timeoutTimer.unref?.();
  }
  get readyState() {
    if (this.connecting) return 'opening';
    if (this.destroyed || (!this.readable && !this.writable)) return 'closed';
    if (this.readable && this.writable) return 'open';
    return this.readable ? 'readOnly' : 'writeOnly';
  }
  address() { return socketAddress(this.io, this.fd); }
  get remoteAddress() { return socketAddress(this.io, this.fd, true)?.address; }
  get remotePort() { return socketAddress(this.io, this.fd, true)?.port; }
  get remoteFamily() { return socketAddress(this.io, this.fd, true)?.family; }
  setNoDelay(enable = true) {
    this._noDelay = !!enable;
    // Winsock rejects option changes while a nonblocking connect is pending.
    // Keep the requested state and apply it before emitting 'connect'.
    if (this.fd !== undefined && !this.connecting) this.io.setNoDelay(this.fd, this._noDelay);
    return this;
  }
  setKeepAlive(enable = false, initialDelay = 0) {
    if (typeof initialDelay !== 'number' || !Number.isFinite(initialDelay) || initialDelay < 0 || initialDelay > 2147483647)
      throw new RangeError('Keepalive delay must be between 0 and 2147483647 milliseconds');
    this._keepAlive = !!enable;
    this._keepAliveDelay = initialDelay;
    if (this.fd !== undefined && !this.connecting)
      this.io.setKeepAlive(this.fd, this._keepAlive, Math.floor(initialDelay / 1000));
    return this;
  }
}

export function socketAddress(io, fd, peer = false) {
  if (fd === undefined) return null;
  const storage = new ArrayBuffer(128), length = new Int32Array([128]);
  const status = peer ? io.api.getpeername(fd, storage, length.buffer) : io.api.getsockname(fd, storage, length.buffer);
  if (status) throw Error('Cannot inspect socket address');
  const text = new Uint8Array(1025), service = new Uint8Array(16);
  if (io.api.getnameinfo(storage, length[0], text.buffer, text.length, service.buffer, service.length, io.numericFlag | (nicotine.platform === 'linux' ? 2 : 8)))
    throw Error('Cannot format socket address');
  const string = bytes => String.fromCharCode(...bytes.subarray(0, bytes.indexOf(0)));
  return {address: string(text), port: Number(string(service)), family: length[0] > 16 ? 'IPv6' : 'IPv4'};
}

export function connect(port, host, callback) { return new Socket(typeof port === 'object' ? port : {}).connect(port, host, callback); }
export const createConnection = connect;
