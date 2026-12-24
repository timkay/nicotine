import { Socket } from './net-socket.js';
import { SocketStream } from './socket-stream.js';
import { Buffer } from './buffer.js';
import { createContext } from '../network/tls/adapter.js';

export function contextOptions(options) {
  const result = {};
  for (const name of ['cert', 'key', 'ca', 'caFile', 'rejectUnauthorized', 'requestCert']) {
    if (options[name] !== undefined) result[name] = options[name];
  }
  return result;
}

export class TLSSocket extends SocketStream {
  constructor(socket, options = {}) {
    super(options);
    this.socket = socket;
    // TLS owns shutdown ordering: TCP EOF must not close the writable half
    // before we can send our reciprocal close_notify alert.
    socket.allowHalfOpen = true;
    this.loop = socket.loop;
    this.options = options;
    this.encrypted = true;
    this.secureConnecting = true;
    this.authorized = false;
    this.authorizationError = null;
    this.destroyed = false;
    this.context = options.secureContext || createContext(contextOptions(options), !!options.isServer);
    try { this.session = this.context.createSession(options.servername || options.host || 'localhost', !!options.isServer); }
    catch (error) { if (!options.secureContext) this.context.close(); throw error; }
    this._read = () => {
      if (!this.drainingRecords) socket.resume();
      this._schedule();
    };
    socket.on('data', bytes => {
      try { this.session.feed(bytes); this._pump(); } catch (error) { this.destroy(error); }
    });
    socket.on('drain', () => { this.blocked = false; this._pump(); });
    socket.on('end', () => {
      this._pump();
      if (!this._ended && !this.destroyed) this.destroy(Error('TLS connection ended without close_notify'));
    });
    socket.on('error', error => this.destroy(error));
    socket.on('timeout', () => this.emit('timeout'));
    socket.on('close', () => {
      if (!this.destroyed) this.destroy();
    });
    socket.on('connect', () => { this.emit('connect'); this._pump(); });
    socket.on('ready', () => this.emit('ready'));
    this._schedule();
  }
  get connecting() { return this.socket.connecting; }
  _schedule() {
    if (this.scheduled || this.destroyed) return;
    this.scheduled = true;
    this.loop.defer(() => { this.scheduled = false; this._pump(); });
  }
  _resumeWrites() { this._schedule(); }
  _drainEncrypted() {
    if (this.blocked) return;
    for (let bytes; (bytes = this.session.drain()) !== null;) {
      if (!this.socket.write(bytes)) { this.blocked = true; return; }
    }
  }
  _pump() {
    if (this.destroyed || this.socket.connecting || this.pumping) return;
    this.pumping = true;
    try {
      if (this.secureConnecting) {
        const complete = this.session.handshake();
        this._drainEncrypted();
        if (!complete) return;
        this.secureConnecting = false;
        this.authorized = this.session.authorized;
        this.authorizationError = this.session.authorizationError;
        if (this.options.checkServerIdentity && !this.options.isServer) {
          const error = this.options.checkServerIdentity(this.options.servername || this.options.host, this.getPeerCertificate());
          if (error) throw error;
        }
        this.emit(this.options.isServer ? 'secure' : 'secureConnect');
        if (this.destroyed) return;
      }
      this._drainEncrypted();
      for (let turn = 0; turn < 16 && !this.destroyed && !this.writableCorked && this.output.length && !this.blocked; turn++) {
        const item = this.output[0];
        if (item.offset < item.bytes.length) {
          const count = this.session.write(item.bytes.subarray(item.offset, item.offset + 16384));
          this._drainEncrypted();
          if (!count) break;
          item.offset += count; this.writableLength -= count;
        }
        if (item.offset === item.bytes.length) { this.output.shift(); item.callback?.(); }
      }
      if (this.destroyed) return;
      if (!this.output.length && !this.blocked && this.needDrain) { this.needDrain = false; this.emit('drain'); }
      if (this.destroyed) return;
      if (!this.output.length && this.writableEnded && !this.shutdownSent && !this.blocked) {
        this.shutdownSent = this.session.shutdown(); this._drainEncrypted();
      }
      if (this.shutdownSent && !this.blocked && !this.socket.writableEnded) {
        this.socket.end(() => this.emit('finish'));
      }
      for (let turn = 0; turn < 16 && !this.destroyed && !this._ended && !this._paused && this._queued < this.highWaterMark; turn++) {
        const bytes = this.session.read();
        this._drainEncrypted();
        if (this.drainingRecords && (bytes === null || !bytes.length)) {
          this.drainingRecords = false;
          this.socket.resume();
        }
        if (bytes === null) break;
        if (!bytes.length) {
          this.push(null);
          if (!this.options.allowHalfOpen) this.end();
          break;
        }
        if (!this.push(Buffer.from(bytes))) break;
        // One TCP read can contain hundreds of small TLS records. Stop the
        // TCP read loop until the engine needs more input, even if the
        // plaintext consumer is flowing and requests another read meanwhile.
        if (turn === 15) {
          this.drainingRecords = true;
          this.socket.pause();
          this._schedule();
        }
      }
      if (this.destroyed) return;
      if (this._paused || this._queued >= this.highWaterMark) this.socket.pause();
      if (this.output.length && !this.blocked && !this.writableCorked) this._schedule();
    } catch (error) { this.destroy(error); }
    finally { this.pumping = false; }
  }
  on(name, callback) {
    super.on(name, callback);
    if (name === 'data') this.loop.defer(() => this.resume());
    return this;
  }
  resume() { super.resume(); this._schedule(); return this; }
  pause() { super.pause(); this.socket.pause(); return this; }
  read() { const bytes = super.read(); this._read(); return bytes; }
  write(value, encoding, callback) {
    if (typeof encoding === 'function') callback = encoding;
    if (this.writableEnded || this.destroyed) throw Error('Write after TLS end');
    const bytes = Buffer.from(value, typeof encoding === 'string' ? encoding : undefined);
    this.output.push({bytes, offset: 0, callback}); this.writableLength += bytes.length;
    const available = this.writableLength < this.highWaterMark;
    if (!available) this.needDrain = true;
    this._schedule(); return available;
  }
  end(value, encoding, callback) {
    if (typeof value === 'function') { callback = value; value = undefined; }
    if (typeof encoding === 'function') callback = encoding;
    if (callback) this.once('finish', callback);
    if (!this.writableEnded && value !== undefined) this.write(value, encoding);
    this.writableEnded = true; this.writableCorked = 0; this._schedule(); return this;
  }
  getPeerCertificate() { return this.session.getPeerCertificate(); }
  setTimeout(milliseconds, callback) {
    this.socket.setTimeout(milliseconds);
    if (callback) {
      if (milliseconds) this.once('timeout', callback);
      else this.removeListener('timeout', callback);
    }
    return this;
  }
  address() { return this.socket.address(); }
  setKeepAlive(enable, initialDelay) { this.socket.setKeepAlive(enable, initialDelay); return this; }
  setNoDelay(enable) { this.socket.setNoDelay(enable); return this; }
  destroy(error) {
    if (this.destroyed) return this;
    this.destroyed = true;
    this.output = []; this.writableLength = 0;
    this.session.close();
    if (!this.options.secureContext) this.context.close();
    this.socket.destroy();
    this.loop.defer(() => {
      try { if (error && !this.emit('error', error)) throw error; }
      finally { this.emit('close', !!error); }
    });
    return this;
  }
}

export function connect(options, callback) {
  const socket = options.socket || new Socket(options);
  if (!options.socket) socket.connect(options);
  const secure = new TLSSocket(socket, options);
  if (callback) secure.once('secureConnect', callback);
  return secure;
}
