import { Stream } from './legacy-stream.js';
export { Stream };
import { Buffer } from './buffer.js';
import { NodeError } from './errors.js';
import { StringDecoder } from './string-decoder.js';

const defer = callback => Promise.resolve().then(callback);
const prematureClose = () => new NodeError('ERR_STREAM_PREMATURE_CLOSE', 'Premature close');
const readableStates = new WeakMap();
const writableStates = new WeakMap();

function destroyStream(stream, error) {
  if (stream.destroyed) return stream;
  stream.destroyed = true;
  stream.errored = error || null;
  stream.readable = stream.writable = false;
  const writeError = error || new NodeError('ERR_STREAM_DESTROYED', 'Stream destroyed');
  if (stream._writes) {
    for (const entry of stream._writes.splice(0)) {
      stream.writableLength -= entry.size;
      defer(() => entry.callback?.(writeError));
    }
    stream._activeWrite?.(writeError);
  }
  if (stream._queue) { stream._queue.length = 0; stream._queued = 0; }
  const complete = failure => defer(() => {
    const reason = failure || error;
    if (reason) {
      stream._errorEmitted = true;
      stream.emit('error', reason);
    }
    stream.closed = true;
    stream.emit('close');
  });
  if (stream._destroy) {
    try { stream._destroy(error || null, complete); } catch (failure) { complete(failure); }
  } else complete(error);
  return stream;
}

export class Readable extends Stream {
  constructor(options = {}) {
    super();
    options ??= {};
    if (options.read) this._read = options.read;
    if (options.destroy) this._destroy = options.destroy;
    this.readableObjectMode = !!(options.objectMode || options.readableObjectMode);
    this.highWaterMark = options.readableHighWaterMark ?? options.highWaterMark ?? (this.readableObjectMode ? 16 : 65536);
    this.readableFlowing = false;
    this.readable = true;
    this._queue = [];
    this._queued = 0;
    this._ended = this._endSent = this._paused = this._inside = false;
    this._reading = this._scheduled = false;
    this.destroyed = false;
    this._pipes = new Map();
  }
  get readableLength() { return this._queued; }
  // Some Node libraries inspect this internal EOF flag before writing to a
  // duplex socket. Keep a live view, not a second copy of the stream state.
  get _readableState() {
    let state = readableStates.get(this);
    if (!state) {
      const stream = this;
      state = {get ended() { return stream._ended; }, get endEmitted() { return stream._endSent; },
        get length() { return stream._queued; }};
      readableStates.set(this, state);
    }
    return state;
  }
  get readableEnded() { return this._endSent; }
  get readableHighWaterMark() { return this.highWaterMark; }
  setEncoding(encoding) {
    if (!['utf8', 'utf-8'].includes(String(encoding).toLowerCase()))
      throw new NodeError('ERR_UNKNOWN_ENCODING', 'Unsupported stream encoding: ' + encoding);
    if (this.readableObjectMode) throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'setEncoding on object streams is unsupported');
    if (!this._decodeUTF8) {
      this._decodeUTF8 = true;
      this._decoder = new StringDecoder('utf8');
      const queued = this._queue.splice(0);
      this._queued = 0;
      for (const chunk of queued) this.push(chunk);
    }
    return this;
  }
  _size(chunk) { return this.readableObjectMode ? 1 : chunk.length; }
  _scheduleReadable() {
    if (this._scheduled || this.destroyed) return;
    this._scheduled = true;
    defer(() => { this._scheduled = false; if (this.readableFlowing) this.resume(); });
  }
  push(chunk) {
    if (this._ended || this.destroyed) return false;
    this._reading = false;
    if (chunk === null) {
      if (this._decodeUTF8) {
        const tail = this._decoder.end();
        if (tail) {
          this._queue.push(tail);
          this._queued += tail.length;
        }
      }
      this._ended = true;
      this._drain();
      return false;
    }
    const value = this._decodeUTF8 ? this._decoder.write(chunk) : this.readableObjectMode || Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (this._decodeUTF8 && !value.length) return true;
    if (this.readableFlowing && !this._paused && !this._queue.length) this.emit('data', value);
    else {
      this._queue.push(value);
      this._queued += this._size(value);
      this.emit('readable');
    }
    this._scheduleReadable();
    return !this._paused && this._queued < this.highWaterMark;
  }
  _drain() {
    while (!this._paused && this.readableFlowing && this._queue.length) {
      const chunk = this._queue.shift();
      this._queued -= this._size(chunk);
      this.emit('data', chunk);
    }
    // EOF is observed by a consumer. An empty paused stream must not emit end
    // before an asynchronous middleware has attached its pipe destination.
    if (this._ended && !this._queue.length && this.readableFlowing) this._finish();
  }
  _finish() {
    if (this._endSent || this._endScheduled) return;
    this._endScheduled = true;
    defer(() => {
      this._endScheduled = false;
      if (this.errored || this._queue.length || this._endSent) return;
      this._endSent = true;
      this.readable = false;
      this.emit('end');
    });
  }
  _requestRead() {
    if (this._reading || this._ended || this.destroyed || !this._read) return;
    this._reading = true;
    try { this._read(this.highWaterMark); } catch (error) { this.destroy(error); }
  }
  pause() { this._paused = true; this.readableFlowing = false; return this; }
  isPaused() { return this._paused; }
  resume() {
    if (this._inside || this._endSent || this.destroyed) return this;
    this._paused = false;
    this.readableFlowing = true;
    this._inside = true;
    try {
      this._drain();
      if (!this._paused && this._queued < this.highWaterMark) this._requestRead();
    } finally { this._inside = false; }
    return this;
  }
  read(size) {
    if (!this._queue.length) this._requestRead();
    if (size === 0 || !this._queue.length) { if (this._ended) this._finish(); return null; }
    const chunk = this._queue.shift();
    this._queued -= this._size(chunk);
    if (this._ended && !this._queue.length) this._finish();
    else defer(() => this._requestRead());
    return chunk;
  }
  on(name, listener) {
    super.on(name, listener);
    if (name === 'data') { this.readableFlowing = true; this._scheduleReadable(); }
    if (name === 'readable') defer(() => this._requestRead());
    return this;
  }
  pipe(destination, options = {}) {
    const data = chunk => { if (destination.write(chunk) === false) this.pause(); };
    const drain = () => this.resume();
    const end = () => { if (options.end !== false && !destination._isStdio) destination.end(); this.unpipe(destination); };
    const close = () => this.unpipe(destination);
    this._pipes.set(destination, {data, drain, end, close});
    this.on('data', data); this.once('end', end);
    destination.on('drain', drain); destination.once('close', close);
    destination.emit('pipe', this);
    this.resume();
    return destination;
  }
  unpipe(destination) {
    for (const [target, handlers] of this._pipes) {
      if (destination && destination !== target) continue;
      this.off('data', handlers.data); this.off('end', handlers.end);
      target.off('drain', handlers.drain); target.off('close', handlers.close);
      this._pipes.delete(target); target.emit('unpipe', this);
    }
    return this;
  }
  destroy(error) { this.unpipe(); return destroyStream(this, error); }
  async *[Symbol.asyncIterator]() {
    try {
      for (;;) {
        if (this.errored) throw this.errored;
        const chunk = this.read();
        if (chunk !== null) yield chunk;
        else if (this._ended) return;
        else if (this.destroyed) throw prematureClose();
        else await new Promise((resolve, reject) => {
          const clean = () => { this.off('readable', ready); this.off('end', ready); this.off('error', fail); this.off('close', closed); };
          const ready = () => { clean(); resolve(); };
          const fail = error => { clean(); reject(error); };
          // The transport can close after EOF has been queued but before the
          // deferred end event fires. Buffered data and EOF remain readable.
          const closed = () => this._ended ? ready() : fail(prematureClose());
          this.once('readable', ready); this.once('end', ready); this.once('error', fail); this.once('close', closed);
        });
      }
    } finally {
      if (!this._ended && !this.destroyed) this.destroy();
    }
  }
  static from(iterable, options = {}) {
    if (typeof iterable === 'string' || Buffer.isBuffer(iterable)) iterable = [iterable];
    const iterator = iterable[Symbol.asyncIterator]?.() || iterable[Symbol.iterator]?.();
    if (!iterator) throw new TypeError('Expected an iterable');
    return new Readable({...options, objectMode: options.objectMode ?? true,
      read() {
        Promise.resolve(iterator.next()).then(async result => {
          if (result.done) this.push(null);
          else {
            const value = await result.value;
            if (value === null) throw new TypeError('Stream values cannot be null');
            this.push(value);
          }
        }).catch(error => this.destroy(error));
      },
      destroy(error, callback) { Promise.resolve(iterator.return?.()).then(() => callback(error), callback); },
    });
  }
}

function initializeWritable(stream, options) {
  options ??= {};
  if (options.write) stream._write = options.write;
  if (options.final) stream._final = options.final;
  if (options.destroy) stream._destroy = options.destroy;
  stream.writableObjectMode = !!(options.objectMode || options.writableObjectMode);
  stream.writableHighWaterMark = options.writableHighWaterMark ?? options.highWaterMark ?? (stream.writableObjectMode ? 16 : 65536);
  stream.writable = true;
  stream.writableLength = 0;
  stream.writableEnded = stream.writableFinished = stream.writableNeedDrain = false;
  stream._writes = [];
  stream._writing = stream._finalizing = false;
  stream.writableCorked = 0;
}

export class Writable extends Stream {
  constructor(options = {}) { super(); initializeWritable(this, options); }
  static [Symbol.hasInstance](value) {
    // Duplex streams have a writable side even though JavaScript cannot give
    // them both Readable and Writable as prototype ancestors.
    return Function.prototype[Symbol.hasInstance].call(this, value) ||
      (this === Writable && value instanceof Duplex);
  }
  get _writableState() {
    let state = writableStates.get(this);
    if (!state) {
      const stream = this;
      state = {get finished() { return stream.writableFinished; }, get errorEmitted() { return !!stream._errorEmitted; }};
      writableStates.set(this, state);
    }
    return state;
  }
  write(chunk, encoding, callback) {
    if (typeof encoding === 'function') { callback = encoding; encoding = undefined; }
    if (this.writableEnded || this.destroyed) {
      const error = new NodeError('ERR_STREAM_WRITE_AFTER_END', 'write after end');
      defer(() => callback?.(error)); this.destroy(error); return false;
    }
    if (chunk === null) throw new TypeError('Stream values cannot be null');
    const value = this.writableObjectMode || Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding);
    const size = this.writableObjectMode ? 1 : value.length;
    this.writableLength += size;
    const ready = this.writableLength < this.writableHighWaterMark;
    if (!ready) this.writableNeedDrain = true;
    this._writes.push({value, size, callback, encoding: this.writableObjectMode ? encoding || 'utf8' : 'buffer'});
    this._flushWrites();
    return ready;
  }
  _flushWrites() {
    if (this._writing || this.writableCorked || this.destroyed) return;
    const entry = this._writes.shift();
    if (!entry) { this._finishWritable(); return; }
    this._writing = true;
    let called = false;
    const complete = error => {
      if (called) return;
      called = true;
      defer(() => {
        this._writing = false;
        this._activeWrite = null;
        this.writableLength -= entry.size;
        entry.callback?.(error);
        if (error) { this.destroy(error); return; }
        if (!this.writableLength && this.writableNeedDrain && !this.writableEnded) {
          this.writableNeedDrain = false; this.emit('drain');
        }
        this._flushWrites();
      });
    };
    this._activeWrite = complete;
    try {
      if (!this._write) throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', '_write is not implemented');
      this._write(entry.value, entry.encoding, complete);
    } catch (error) { complete(error); }
  }
  _finishWritable() {
    if (!this.writableEnded || this.writableFinished || this._finalizing || this.destroyed) return;
    this._finalizing = true;
    let called = false;
    const complete = error => {
      if (called) return;
      called = true;
      defer(() => {
        if (error) { this.destroy(error); return; }
        if (this.destroyed) return;
        this.writableFinished = true; this.writable = false;
        this.emit('finish');
      });
    };
    try { if (this._final) this._final(complete); else complete(); } catch (error) { complete(error); }
  }
  end(chunk, encoding, callback) {
    if (typeof chunk === 'function') { callback = chunk; chunk = undefined; }
    else if (typeof encoding === 'function') { callback = encoding; encoding = undefined; }
    if (callback) { if (this.writableFinished) defer(callback); else this.once('finish', callback); }
    if (chunk !== undefined && chunk !== null) this.write(chunk, encoding);
    this.writableEnded = true;
    this.writableCorked = 0;
    this._flushWrites();
    return this;
  }
  cork() { this.writableCorked++; }
  uncork() { if (this.writableCorked) this.writableCorked--; this._flushWrites(); }
  destroy(error) { return destroyStream(this, error); }
}

export class Duplex extends Readable {
  constructor(options = {}) {
    super(options); initializeWritable(this, options);
    options ??= {};
    if (options.allowHalfOpen === false) this.once('end', () => this.end());
  }
}
for (const name of Object.getOwnPropertyNames(Writable.prototype)) {
  if (name !== 'constructor' && name !== 'destroy') Object.defineProperty(Duplex.prototype, name, Object.getOwnPropertyDescriptor(Writable.prototype, name));
}

export class Transform extends Duplex {
  constructor(options = {}) {
    super(options);
    options ??= {};
    if (options.transform) this._transform = options.transform;
    if (options.flush) this._flush = options.flush;
  }
  _read() { this._reading = false; const ready = this._transformReady; this._transformReady = null; ready?.(); }
  _write(chunk, encoding, callback) {
    this._transform(chunk, encoding, (error, value) => {
      if (error) { callback(error); return; }
      if (value !== undefined && value !== null) this.push(value);
      if (this._queued >= this.highWaterMark && !this.readableFlowing) this._transformReady = callback;
      else callback();
    });
  }
  _final(callback) {
    const complete = (error, value) => {
      if (value !== undefined && value !== null) this.push(value);
      if (!error) this.push(null);
      callback(error);
    };
    if (this._flush) this._flush(complete); else complete();
  }
}
export class PassThrough extends Transform {
  _transform(chunk, encoding, callback) { callback(null, chunk); }
}

export function finished(stream, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  options ||= {};
  let reading = options.readable !== false && stream.readable !== false && typeof stream.read === 'function' && !stream.readableEnded;
  let writing = options.writable !== false && typeof stream.write === 'function' && !stream.writableFinished;
  let called = false;
  const cleanup = () => { stream.off('end', end); stream.off('finish', finish); stream.off('error', fail); stream.off('close', close); };
  const complete = error => { if (called) return; called = true; callback(error); };
  const check = () => { if (!reading && !writing) complete(); };
  const end = () => { reading = false; check(); };
  const finish = () => { writing = false; check(); };
  const fail = error => complete(error);
  const close = () => { if (reading || writing) complete(prematureClose()); else check(); };
  stream.on('end', end); stream.on('finish', finish); stream.on('error', fail); stream.on('close', close);
  defer(() => {
    if (stream.errored) fail(stream.errored);
    else if (stream.closed || stream.destroyed) close();
    else check();
  });
  return cleanup;
}

export function pipeline(...streams) {
  const callback = typeof streams[streams.length - 1] === 'function' ? streams.pop() : () => {};
  if (Array.isArray(streams[0])) streams = streams[0];
  if (streams.length < 2) throw new TypeError('pipeline requires at least two streams');
  let remaining = streams.length;
  let called = false;
  const done = error => {
    if (called) return;
    if (!error && --remaining) return;
    called = true;
    if (error) for (const stream of streams) stream.destroy?.(error);
    callback(error || null);
  };
  streams.forEach((stream, index) => finished(stream, {readable: index < streams.length - 1, writable: index > 0}, done));
  for (let index = 0; index < streams.length - 1; index++) streams[index].pipe(streams[index + 1]);
  return streams[streams.length - 1];
}

const api = Object.assign(Stream, {Stream, Readable, Writable, Duplex, Transform, PassThrough, finished, pipeline});
export default api;
