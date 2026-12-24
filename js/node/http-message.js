import { Readable } from './stream.js';
import { EventEmitter } from './events.js';
import { Buffer } from './buffer.js';
import { NodeError } from './errors.js';
import { HTTPParser, framing, validateHeader, headerBytes, invalid } from './http-parser.js';

export const STATUS_CODES = {100:'Continue', 101:'Switching Protocols', 200:'OK', 201:'Created', 202:'Accepted',
  204:'No Content', 206:'Partial Content', 301:'Moved Permanently', 302:'Found', 304:'Not Modified', 307:'Temporary Redirect',
  308:'Permanent Redirect', 400:'Bad Request', 401:'Unauthorized', 403:'Forbidden', 404:'Not Found', 405:'Method Not Allowed',
  408:'Request Timeout', 413:'Payload Too Large', 417:'Expectation Failed', 429:'Too Many Requests', 500:'Internal Server Error',
  501:'Not Implemented', 502:'Bad Gateway', 503:'Service Unavailable'};

export function emitError(target, error) { if (!target.emit('error', error)) throw error; }

export class IncomingMessage extends Readable {
  constructor(socket, head, parser) {
    super(); Object.assign(this, head);
    this.socket = this.connection = socket;
    this.parser = parser;
    this.httpVersionMajor = 1; this.httpVersionMinor = Number(head.httpVersion.split('.')[1]);
    this.complete = false; this.aborted = false; this.destroyed = false;
    this.trailers = {}; this.rawTrailers = [];
    this._read = () => this._resumeParser();
  }
  _resumeParser() {
    try { this.parser.resume(); if (!this.parser.paused && !this.parser.done) this.socket.resume(); }
    catch (error) { this.destroy(error); }
  }
  resume() { super.resume(); this._resumeParser(); return this; }
  read() { const bytes = super.read(); if (this._queued < this.highWaterMark) this._resumeParser(); return bytes; }
  destroy(error) {
    if (this.destroyed) return this;
    this.destroyed = true;
    this.socket.destroy(error);
    return this;
  }
}

export class OutgoingMessage extends EventEmitter {
  constructor(socket) {
    super();
    this._headers = new Map();
    this.headersSent = false; this.writableEnded = false; this.writableFinished = false;
    this.destroyed = false; this.bodyBytes = 0;
    this._onDrain = () => this.emit('drain');
    if (socket) this._attachSocket(socket);
  }
  _attachSocket(socket) {
    this.socket = this.connection = socket;
    socket.on('drain', this._onDrain);
  }
  get writableLength() { return this.socket.writableLength; }
  get writableHighWaterMark() { return this.socket.writableHighWaterMark || this.socket.highWaterMark; }
  get finished() { return this.writableEnded; }
  setHeader(name, value) {
    if (this.headersSent) throw new NodeError('ERR_HTTP_HEADERS_SENT', 'Headers already sent');
    for (const item of Array.isArray(value) ? value : [value]) validateHeader(String(name), item);
    this._headers.set(String(name).toLowerCase(), {name: String(name), value}); return this;
  }
  getHeader(name) { return this._headers.get(String(name).toLowerCase())?.value; }
  hasHeader(name) { return this._headers.has(String(name).toLowerCase()); }
  getHeaderNames() { return [...this._headers.keys()]; }
  getHeaders() { return Object.fromEntries([...this._headers].map(([key, entry]) => [key, entry.value])); }
  removeHeader(name) {
    if (this.headersSent) throw new NodeError('ERR_HTTP_HEADERS_SENT', 'Headers already sent');
    this._headers.delete(String(name).toLowerCase());
  }
  _sendHead(hasBody) {
    if (this.headersSent) return;
    this.noBody = this.req && (this.req.method === 'HEAD' || [204, 304].includes(this.statusCode));
    if (this.req && (this.statusCode < 200 || this.statusCode > 999 || !Number.isInteger(this.statusCode)))
      throw new NodeError('ERR_HTTP_INVALID_STATUS_CODE', 'Invalid final response status');
    if (this.req && this.sendDate && !this.hasHeader('date')) this.setHeader('Date', new Date().toUTCString());
    if (this.req || !this.hasHeader('connection'))
      this.setHeader('Connection', this.agent?.keepAlive ? 'keep-alive' : 'close');
    if (this.noBody) this.removeHeader('transfer-encoding');
    else if (!this.hasHeader('content-length') && !this.hasHeader('transfer-encoding')) {
      if (hasBody) this.setHeader('Transfer-Encoding', 'chunked');
      else this.setHeader('Content-Length', '0');
    }
    const headers = Object.fromEntries([...this._headers].map(([key, entry]) => [key, String(entry.value)]));
    this.frame = framing(headers);
    const start = this.req ? 'HTTP/1.1 ' + this.statusCode + ' ' + (this.statusMessage ?? STATUS_CODES[this.statusCode] ?? 'unknown')
      : this.method + ' ' + this.path + ' HTTP/1.1';
    if (/[\r\n]/.test(start)) throw invalid('Invalid HTTP start line');
    let text = start + '\r\n';
    for (const {name, value} of this._headers.values())
      for (const item of Array.isArray(value) ? value : [value]) text += name + ': ' + item + '\r\n';
    this.headersSent = true;
    this.socket.write(headerBytes(text + '\r\n'));
  }
  flushHeaders() { this._sendHead(true); }
  write(value, encoding, callback) {
    if (typeof encoding === 'function') { callback = encoding; encoding = undefined; }
    if (this.writableEnded) throw new NodeError('ERR_STREAM_WRITE_AFTER_END', 'HTTP write after end');
    const bytes = value instanceof Uint8Array ? value : Buffer.from(value, encoding);
    this._sendHead(true);
    if (this.noBody || !bytes.length) { if (callback) this.socket.loop.defer(callback); return true; }
    this.bodyBytes += bytes.length;
    if (this.frame.length !== null && this.bodyBytes > this.frame.length) throw invalid('Body exceeds Content-Length');
    if (this.frame.chunked) {
      const framed = Buffer.concat([Buffer.from(bytes.length.toString(16) + '\r\n'), bytes, Buffer.from('\r\n')]);
      return this.socket.write(framed, callback);
    }
    return this.socket.write(bytes, callback);
  }
  end(value, encoding, callback) {
    if (typeof value === 'function') { callback = value; value = undefined; }
    if (typeof encoding === 'function') { callback = encoding; encoding = undefined; }
    if (callback) this.once('finish', callback);
    if (this.writableEnded) return this;
    if (value !== undefined && value !== null) this.write(value, encoding);
    this._sendHead(false);
    if (!this.noBody && this.frame.length !== null && this.frame.length !== this.bodyBytes) throw invalid('Body differs from Content-Length');
    this.writableEnded = true;
    const final = this.frame.chunked && !this.noBody ? '0\r\n\r\n' : '';
    const finished = () => { if (!this.destroyed) { this.writableFinished = true; this.emit('finish'); } };
    // Clients keep the read side open for the response; servers finish their
    // socket only after all queued response bytes have left the write queue.
    if (this.req) this.socket.end(final, finished);
    else this.socket.write(final, finished);
    return this;
  }
  destroy(error) { this.destroyed = true; this.socket.destroy(error); return this; }
}

export function incoming(socket, settings) {
  let message, failed = false;
  const fail = error => {
    if (failed) return; failed = true;
    if (message && !message.complete) {
      message.aborted = true; message.destroyed = true; message.emit('aborted');
      if (message.listenerCount('error')) message.emit('error', error);
    }
    settings.onError(error); socket.destroy();
  };
  const parser = new HTTPParser({...settings,
    onHead: (head, interim) => {
      if (interim) { settings.onInformation?.(head); return; }
      message = new IncomingMessage(socket, head, parser);
      return settings.onMessage(message);
    },
    onUpgrade: (kind, head) => {
      message.complete = true;
      for (const [name, handler] of Object.entries(handlers)) socket.removeListener(name, handler);
      settings.onUpgrade?.(kind, message, head);
    },
    onData: bytes => message.push(bytes),
    onEnd: trailers => {
      message.complete = true;
      message.trailers = trailers.headers; message.rawTrailers = trailers.rawHeaders;
      message.push(null);
      settings.onComplete?.(message);
    }});
  const handlers = {
    data: bytes => { try { parser.feed(bytes); if (parser.paused) socket.pause(); } catch (error) { fail(error); } },
    end: () => { try { parser.eof(); } catch (error) { fail(error); } },
    // A peer may close TLS without close_notify after a fully framed HTTP
    // message. It cannot invalidate a message already completed by its own
    // Content-Length or chunk framing; incomplete messages still fail.
    error: error => { if (!parser.done) fail(error); },
    close: () => {
    if (!parser.done && !failed) fail(new NodeError('ECONNRESET', 'HTTP connection closed prematurely'));
    if (message) message.emit('close');
    },
  };
  for (const [name, handler] of Object.entries(handlers)) socket.on(name, handler);
  return () => {
    for (const [name, handler] of Object.entries(handlers)) socket.removeListener(name, handler);
  };
}
