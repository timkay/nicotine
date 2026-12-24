import { Transform } from './stream.js';
import { Buffer } from './buffer.js';
import { NodeError } from './errors.js';
import { backend } from '../zlib/backend.js';

export const constants = Object.freeze({DEFLATE: 1, INFLATE: 2, Z_DEFAULT_CHUNK: 16384,
  Z_DEFAULT_COMPRESSION: -1, Z_DEFAULT_MEMLEVEL: 8, Z_DEFAULT_STRATEGY: 0,
  Z_DEFAULT_WINDOWBITS: 15, Z_NO_FLUSH: 0, Z_PARTIAL_FLUSH: 1, Z_SYNC_FLUSH: 2,
  Z_FULL_FLUSH: 3, Z_FINISH: 4, Z_OK: 0, Z_STREAM_END: 1, Z_BUF_ERROR: -5});
function option(value, name, fallback, minimum, maximum) {
  if (value === undefined || (typeof value === 'number' && Number.isNaN(value))) return fallback;
  if (typeof value !== 'number') throw new NodeError('ERR_INVALID_ARG_TYPE', name + ' must be a number');
  if (value < minimum || value > maximum)
    throw new NodeError('ERR_OUT_OF_RANGE', name + ' is outside the supported range');
  // Node accepts fractional options and truncates them before calling zlib.
  return Math.trunc(value);
}

class ZlibHandle {
  constructor(mode) {
    if (mode !== 1 && mode !== 2) throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'Unsupported zlib mode');
    this.mode = mode;
    this.closed = false;
  }
  init(windowBits, level, memLevel, strategy, state, callback, dictionary) {
    if (dictionary !== undefined) throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'Streaming dictionaries are not implemented');
    this.settings = {windowBits, level, memLevel, strategy};
    this.writeState = state;
  }
  start() {
    if (this.closed) throw Error('Zlib handle is closed');
    if (this.context) return;
    if (!backend) throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'Windows streaming zlib is not implemented');
    this.context = new backend.ZlibContext(this.mode, this.settings);
  }
  writeSync(flush, input, inputOffset, inputLength, output, outputOffset, outputLength) {
    this.start();
    const status = this.context.write(flush, input, inputOffset, inputLength, output, outputOffset, outputLength);
    this.writeState[0] = this.context.availableOut;
    this.writeState[1] = this.context.availableIn;
    this.ended = status === 1;
    if (![0, 1, -5].includes(status)) {
      this.close();
      if (this.onerror) this.onerror('zlib operation failed', status, 'Z_DATA_ERROR');
      else throw new NodeError('Z_DATA_ERROR', 'zlib operation failed: ' + status);
    }
  }
  close() {
    this.context?.close();
    this.context = null;
    this.closed = true;
  }
}
class ZlibStream extends Transform {
  constructor(mode, options = {}) {
    super(options);
    this._writeState = new Uint32Array(2);
    this._handle = new ZlibHandle(mode);
    const windowBits = mode === 2 && (options.windowBits === 0 || options.windowBits === null) ? 0
      : option(options.windowBits, 'windowBits', 15, 8, 15);
    this._handle.init(windowBits, option(options.level, 'level', -1, -1, 9),
      option(options.memLevel, 'memLevel', 8, 1, 9),
      option(options.strategy, 'strategy', 0, 0, 4),
      this._writeState, undefined, options.dictionary);
    this.once('end', () => this.destroy());
  }
  process(chunk, flush) {
    let offset = 0;
    do {
      const output = Buffer.alloc(16384);
      this._handle.writeSync(flush, chunk, offset, chunk.length - offset, output, 0, output.length);
      offset = chunk.length - this._writeState[1];
      const written = output.length - this._writeState[0];
      if (written) this.push(output.subarray(0, written));
      if (this._handle.ended || this._writeState[0]) break;
    } while (true);
    if (flush === 4 && !this._handle.ended) throw new NodeError('Z_BUF_ERROR', 'Incomplete compressed stream');
  }
  _transform(chunk, encoding, callback) {
    try { this.process(chunk, 0); callback(); } catch (error) { callback(error); }
  }
  _flush(callback) {
    try { this.process(Buffer.alloc(0), 4); this._handle.close(); callback(); } catch (error) { callback(error); }
  }
  _destroy(error, callback) { this._handle.close(); callback(error); }
  close(callback) { if (callback) this.once('close', callback); this.destroy(); }
}
export function createInflate(options) { return new ZlibStream(2, options); }
export function createDeflate(options) { return new ZlibStream(1, options); }
