import { fromBase64, fromHex, textFrom, toBase64, toHex } from './data.js';
import { decodeHexPairs } from '../hex.js';
import { decodeBase64Quartets, tryPaddedBase64 } from '../base64-decode.js';
import { encodeUTF8, utf8ByteLength, writeUTF8 } from '../utf8.js';
import { latin1 } from '../latin1.js';
import { repeatBytes } from '../repeat-bytes.js';

// Actual host limits, not V8's limits: sizeOf enforces the buffer limit and
// QuickJS defines JS_STRING_LEN_MAX as (1 << 30) - 1.
export const constants = Object.freeze({MAX_LENGTH: 0x3fffffff, MAX_STRING_LENGTH: 0x3fffffff});
export const kMaxLength = constants.MAX_LENGTH;
export const kStringMaxLength = constants.MAX_STRING_LENGTH;

function invalidType(name) {
  const error = new TypeError('Invalid ' + name);
  error.code = 'ERR_INVALID_ARG_TYPE';
  throw error;
}
function outOfRange(name, code = 'ERR_OUT_OF_RANGE') {
  const error = new RangeError(name + ' is out of range');
  error.code = code;
  throw error;
}
function sizeOf(size) {
  if (typeof size !== 'number') invalidType('size');
  if (!Number.isFinite(size) || size < 0 || size > 0x3fffffff) outOfRange('size');
  return Math.trunc(size);
}
function bounds(buffer, offset, width) {
  if (typeof offset !== 'number') invalidType('offset');
  if (Number.isInteger(offset) && width > buffer.length) outOfRange('offset', 'ERR_BUFFER_OUT_OF_BOUNDS');
  if (!Number.isInteger(offset) || offset < 0 || offset + width > buffer.length) outOfRange('offset');
  return offset;
}
function widthOf(width) {
  if (typeof width !== 'number') invalidType('byteLength');
  if (!Number.isInteger(width) || width < 1 || width > 6) outOfRange('byteLength');
  return width;
}
function encodingOf(value = 'utf8') {
  switch (String(value).toLowerCase()) {
    case 'utf8': case 'utf-8': return 'utf8';
    case 'utf16le': case 'utf-16le': case 'ucs2': case 'ucs-2': return 'utf16le';
    case 'latin1': case 'binary': return 'latin1';
    case 'ascii': case 'hex': case 'base64': case 'base64url': return String(value).toLowerCase();
    default: {
      const error = new TypeError('Unknown encoding: ' + value);
      error.code = 'ERR_UNKNOWN_ENCODING';
      throw error;
    }
  }
}
function hexByteLength(text) {
  // Node stops decoding at the first invalid pair or incomplete final nibble.
  const invalid = text.search(/[^a-fA-F0-9]/);
  return Math.floor((invalid < 0 ? text.length : invalid) / 2);
}
function base64Bytes(text, capacity = Infinity) {
  const digits = Math.ceil(capacity / 3) * 4;
  if (text.length <= digits) {
    const padded = tryPaddedBase64(text);
    if (padded) return padded;
  }
  // Whitespace and other ignored characters do not contribute to the byte
  // count. Collect only enough alphabet characters for the destination.
  let clean = '';
  for (let at = 0; at < text.length && clean.length < digits;) {
    const block = text.slice(at, at + Math.max(256, digits - clean.length));
    const end = block.indexOf('=');
    const part = end < 0 ? block : block.slice(0, end);
    clean += part.replace(/[^A-Za-z0-9+/_-]/g, '').replace(/-/g, '+').replace(/_/g, '/');
    if (end >= 0) break;
    at += block.length;
  }
  clean = clean.slice(0, digits);
  const complete = clean.slice(0, clean.length - (clean.length % 4 === 1 ? 1 : 0));
  return decodeBase64Quartets(complete.padEnd(Math.ceil(complete.length / 4) * 4, '='));
}
function writeCodeUnits(text, encoding, bytes) {
  const width = encoding === 'utf16le' ? 2 : 1;
  const units = Math.min(text.length, Math.floor(bytes.length / width));
  for (let index = 0; index < units; index++) {
    const value = text.charCodeAt(index);
    if (encoding === 'utf16le') { bytes[index * 2] = value; bytes[index * 2 + 1] = value >>> 8; }
    else bytes[index] = value;
  }
  return units * width;
}
function encoded(text, encoding, capacity = Infinity) {
  if (encoding === 'utf8') {
    // Fill may stop mid-character. Include the low surrogate if a pair
    // starts at the last code unit that could contribute a byte.
    return encodeUTF8(text.slice(0, capacity + 1));
  }
  if (encoding === 'hex') {
    const prefix = text.slice(0, capacity * 2);
    return decodeHexPairs(prefix.slice(0, hexByteLength(prefix) * 2));
  }
  if (encoding === 'base64' || encoding === 'base64url') return base64Bytes(text, capacity);
  const width = encoding === 'utf16le' ? 2 : 1;
  const units = Math.min(text.length, Math.ceil(capacity / width));
  const bytes = new Uint8Array(units * width);
  writeCodeUnits(text, encoding, bytes);
  return bytes;
}
function integer(value, defaultValue = 0) {
  const number = Number(value);
  return Number.isNaN(number) ? defaultValue : Math.trunc(number);
}
function readInteger(buffer, offset, width, little, signed) {
  bounds(buffer, offset, width);
  let value = 0;
  for (let index = 0; index < width; index++) value = value * 256 + buffer[offset + (little ? width - index - 1 : index)];
  const limit = 2 ** (width * 8);
  return signed && value >= limit / 2 ? value - limit : value;
}
function writeInteger(buffer, value, offset, width, little, signed) {
  bounds(buffer, offset, width);
  value = +value;
  const limit = 2 ** (width * 8);
  const minimum = signed ? -limit / 2 : 0;
  const maximum = signed ? limit / 2 - 1 : limit - 1;
  if (value < minimum || value > maximum) outOfRange('value');
  value = Math.trunc(value) || 0;
  if (value < 0) value += limit;
  for (let index = 0; index < width; index++) {
    buffer[offset + (little ? index : width - index - 1)] = value % 256;
    value = Math.floor(value / 256);
  }
  return offset + width;
}
function dataView(buffer, offset, width) {
  bounds(buffer, offset, width);
  return new DataView(buffer.buffer, buffer.byteOffset + offset, width);
}
function compare(left, right) {
  if (!(left instanceof Uint8Array) || !(right instanceof Uint8Array)) invalidType('buffer');
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
  }
  return left.length === right.length ? 0 : left.length < right.length ? -1 : 1;
}

export class Buffer extends Uint8Array {
  static from(value, encodingOrOffset, length) {
    if (typeof value === 'string') {
      const encoding = typeof encodingOrOffset === 'string' && encodingOrOffset || 'utf8';
      const bytes = encoded(value, encodingOf(encoding));
      return new Buffer(bytes.buffer, bytes.byteOffset, bytes.length);
    }
    if (value instanceof ArrayBuffer || typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer) {
      const offset = integer(encodingOrOffset ?? 0);
      const count = length === undefined ? value.byteLength - offset : integer(length);
      if (offset > value.byteLength || offset + count > value.byteLength) outOfRange('offset/length', 'ERR_BUFFER_OUT_OF_BOUNDS');
      if (offset < 0 || count < 0) outOfRange('offset/length');
      return new Buffer(value, offset, count);
    }
    if (value == null || typeof value === 'number') invalidType('value');
    if (value.type === 'Buffer' && Array.isArray(value.data)) return Buffer.from(value.data);
    if (Array.isArray(value) || ArrayBuffer.isView(value) || typeof value.length === 'number') {
      const count = Math.max(0, integer(value.length));
      const result = new Buffer(sizeOf(count));
      if (count) result.set(value);
      return result;
    }
    if (typeof value.valueOf === 'function' && value.valueOf() !== value) return Buffer.from(value.valueOf(), encodingOrOffset);
    if (value[Symbol.toPrimitive]) return Buffer.from(value[Symbol.toPrimitive]('string'), encodingOrOffset);
    invalidType('value');
  }
  static alloc(size, fill = 0, encoding) {
    const buffer = new Buffer(sizeOf(size));
    if (fill !== 0) buffer.fill(fill, 0, undefined, encoding);
    return buffer;
  }
  static allocUnsafe(size) { return new Buffer(sizeOf(size)); }
  static allocUnsafeSlow(size) { return Buffer.allocUnsafe(size); }
  static concat(list, total) {
    if (!Array.isArray(list)) invalidType('list');
    if (total === undefined) total = list.reduce((sum, item) => sum + item.length, 0);
    const buffer = Buffer.alloc(total);
    let offset = 0;
    for (const item of list) {
      if (!(item instanceof Uint8Array)) invalidType('list element');
      const count = Math.min(item.length, Math.max(0, buffer.length - offset));
      buffer.set(item.subarray(0, count), offset);
      offset += count;
    }
    return buffer;
  }
  static isBuffer(value) { return value instanceof Buffer; }
  static isEncoding(value) { try { return typeof value === 'string' && !!encodingOf(value); } catch { return false; } }
  static byteLength(value, encoding = 'utf8') {
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return value.byteLength;
    if (typeof value !== 'string') invalidType('value');
    switch (encodingOf(encoding)) {
      case 'utf8': return utf8ByteLength(value);
      case 'utf16le': return value.length * 2;
      case 'ascii': case 'latin1': return value.length;
      case 'hex': return hexByteLength(value);
      case 'base64': case 'base64url': return base64Bytes(value).length;
    }
  }
  static compare(left, right) { return compare(left, right); }
  slice(start, end) { return this.subarray(start, end); }
  subarray(start, end) { return super.subarray(start, end); }
  utf8Slice(start = 0, end = this.length) {
    return this.toString('utf8', start, end);
  }
  base64Slice(start = 0, end = this.length) {
    return this.toString('base64', start, end);
  }
  latin1Slice(start = 0, end = this.length) {
    return this.toString('latin1', start, end);
  }
  latin1Write(text, offset = 0, length = this.length - offset) {
    return this.write(text, offset, length, 'latin1');
  }
  utf8Write(text, offset = 0, length = this.length - offset) {
    return this.write(text, offset, length, 'utf8');
  }
  toString(encoding = 'utf8', start = 0, end = this.length) {
    encoding = encodingOf(encoding || 'utf8');
    start = Math.min(this.length, Math.max(0, integer(start)));
    end = Math.min(this.length, Math.max(start, integer(end)));
    const bytes = this.subarray(start, end);
    if (encoding === 'utf8') return textFrom(bytes);
    if (encoding === 'latin1') return latin1(bytes);
    if (encoding === 'hex') return toHex(bytes);
    if (encoding === 'base64' || encoding === 'base64url') return toBase64(bytes, encoding);
    let text = '';
    if (encoding === 'utf16le') {
      for (let index = 0; index + 1 < bytes.length; index += 2) text += String.fromCharCode(bytes[index] | bytes[index + 1] << 8);
    } else for (const byte of bytes) text += String.fromCharCode(byte & 127);
    return text;
  }
  write(text, offset = 0, length, encoding = 'utf8') {
    if (typeof text !== 'string') invalidType('string');
    if (typeof offset === 'string') { encoding = offset; offset = 0; length = this.length; }
    else if (typeof length === 'string') { encoding = length; length = undefined; }
    bounds(this, offset, 0);
    if (length === undefined) length = this.length - offset;
    if (typeof length !== 'number') invalidType('length');
    if (!Number.isInteger(length) || length < 0) outOfRange('length');
    encoding = encodingOf(encoding);
    const target = this.subarray(offset, offset + length);
    if (!target.length) return 0;
    if (encoding === 'utf8') return writeUTF8(text, target);
    if (encoding === 'utf16le' || encoding === 'latin1' || encoding === 'ascii')
      return writeCodeUnits(text, encoding, target);
    const bytes = encoded(text, encoding, target.length);
    const count = Math.min(bytes.length, target.length);
    target.set(bytes.subarray(0, count));
    return count;
  }
  fill(value, start = 0, end = this.length, encoding = 'utf8') {
    if (typeof start === 'string') { encoding = start; start = 0; end = this.length; }
    else if (typeof end === 'string') { encoding = end; end = this.length; }
    bounds(this, start, 0); bounds(this, end, 0);
    if (end <= start) return this;
    if (typeof value === 'string') value = value.length ? encoded(value, encodingOf(encoding), end - start) : 0;
    if (value instanceof Uint8Array) {
      if (!value.length) {
        const error = new TypeError('The fill value is empty'); error.code = 'ERR_INVALID_ARG_VALUE'; throw error;
      }
      if (value.length === 1) return super.fill(value[0], start, end);
      const length = end - start;
      const period = Math.min(value.length, length);
      // Typed-array set also preserves the pattern when it overlaps the destination.
      this.set(value.subarray(0, period), start);
      repeatBytes(this, start, period, length);
    } else super.fill(Number(value) || 0, start, end);
    return this;
  }
  copy(target, targetStart = 0, sourceStart = 0, sourceEnd = this.length) {
    if (!(target instanceof Uint8Array)) invalidType('target');
    targetStart = integer(targetStart); sourceStart = integer(sourceStart); sourceEnd = integer(sourceEnd);
    if (targetStart < 0 || sourceStart < 0 || sourceStart > this.length || sourceEnd < 0) outOfRange('copy offset');
    const count = Math.max(0, Math.min(sourceEnd, this.length) - sourceStart);
    const copied = Math.max(0, Math.min(count, target.length - targetStart));
    if (copied) target.set(this.subarray(sourceStart, sourceStart + copied), targetStart);
    return copied;
  }
  equals(other) { return compare(this, other) === 0; }
  compare(other, targetStart = 0, targetEnd = other.length, sourceStart = 0, sourceEnd = this.length) {
    bounds(this, sourceStart, 0); bounds(this, sourceEnd, 0);
    bounds(other, targetStart, 0); bounds(other, targetEnd, 0);
    return compare(this.subarray(sourceStart, sourceEnd), other.subarray(targetStart, targetEnd));
  }
  indexOf(value, byteOffset = 0, encoding) {
    if (typeof byteOffset === 'string') { encoding = byteOffset; byteOffset = 0; }
    byteOffset = integer(byteOffset);
    if (byteOffset < 0) byteOffset = Math.max(0, this.length + byteOffset);
    if (typeof value === 'number') return super.indexOf(value & 255, byteOffset);
    if (typeof value === 'string') value = Buffer.from(value, encoding);
    if (!(value instanceof Uint8Array)) invalidType('value');
    if (!value.length) return Math.min(byteOffset, this.length);
    for (let offset = byteOffset; offset <= this.length - value.length; offset++) {
      let index = 0;
      while (index < value.length && this[offset + index] === value[index]) index++;
      if (index === value.length) return offset;
    }
    return -1;
  }
  includes(value, offset, encoding) { return this.indexOf(value, offset, encoding) !== -1; }
  toJSON() { return {type: 'Buffer', data: Array.from(this)}; }
  readUInt8(offset = 0) { return readInteger(this, offset, 1, true, false); }
  readUInt16LE(offset = 0) { return readInteger(this, offset, 2, true, false); }
  readUInt16BE(offset = 0) { return readInteger(this, offset, 2, false, false); }
  readUInt32LE(offset = 0) { return readInteger(this, offset, 4, true, false); }
  readUInt32BE(offset = 0) { return readInteger(this, offset, 4, false, false); }
  readInt8(offset = 0) { return readInteger(this, offset, 1, true, true); }
  readInt16LE(offset = 0) { return readInteger(this, offset, 2, true, true); }
  readInt16BE(offset = 0) { return readInteger(this, offset, 2, false, true); }
  readInt32LE(offset = 0) { return readInteger(this, offset, 4, true, true); }
  readInt32BE(offset = 0) { return readInteger(this, offset, 4, false, true); }
  readUIntLE(offset, width) { return readInteger(this, offset, widthOf(width), true, false); }
  readUIntBE(offset, width) { return readInteger(this, offset, widthOf(width), false, false); }
  readIntLE(offset, width) { return readInteger(this, offset, widthOf(width), true, true); }
  readIntBE(offset, width) { return readInteger(this, offset, widthOf(width), false, true); }
  writeUInt8(value, offset = 0) { return writeInteger(this, value, offset, 1, true, false); }
  writeUInt16LE(value, offset = 0) { return writeInteger(this, value, offset, 2, true, false); }
  writeUInt16BE(value, offset = 0) { return writeInteger(this, value, offset, 2, false, false); }
  writeUInt32LE(value, offset = 0) { return writeInteger(this, value, offset, 4, true, false); }
  writeUInt32BE(value, offset = 0) { return writeInteger(this, value, offset, 4, false, false); }
  writeInt8(value, offset = 0) { return writeInteger(this, value, offset, 1, true, true); }
  writeInt16LE(value, offset = 0) { return writeInteger(this, value, offset, 2, true, true); }
  writeInt16BE(value, offset = 0) { return writeInteger(this, value, offset, 2, false, true); }
  writeInt32LE(value, offset = 0) { return writeInteger(this, value, offset, 4, true, true); }
  writeInt32BE(value, offset = 0) { return writeInteger(this, value, offset, 4, false, true); }
  writeUIntLE(value, offset, width) { return writeInteger(this, value, offset, widthOf(width), true, false); }
  writeUIntBE(value, offset, width) { return writeInteger(this, value, offset, widthOf(width), false, false); }
  writeIntLE(value, offset, width) { return writeInteger(this, value, offset, widthOf(width), true, true); }
  writeIntBE(value, offset, width) { return writeInteger(this, value, offset, widthOf(width), false, true); }
  readFloatLE(offset = 0) { return dataView(this, offset, 4).getFloat32(0, true); }
  readFloatBE(offset = 0) { return dataView(this, offset, 4).getFloat32(0, false); }
  readDoubleLE(offset = 0) { return dataView(this, offset, 8).getFloat64(0, true); }
  readDoubleBE(offset = 0) { return dataView(this, offset, 8).getFloat64(0, false); }
  writeFloatLE(value, offset = 0) { dataView(this, offset, 4).setFloat32(0, value, true); return offset + 4; }
  writeFloatBE(value, offset = 0) { dataView(this, offset, 4).setFloat32(0, value, false); return offset + 4; }
  writeDoubleLE(value, offset = 0) { dataView(this, offset, 8).setFloat64(0, value, true); return offset + 8; }
  writeDoubleBE(value, offset = 0) { dataView(this, offset, 8).setFloat64(0, value, false); return offset + 8; }
  readBigUInt64LE(offset = 0) { return dataView(this, offset, 8).getBigUint64(0, true); }
  readBigUInt64BE(offset = 0) { return dataView(this, offset, 8).getBigUint64(0, false); }
  readBigInt64LE(offset = 0) { return dataView(this, offset, 8).getBigInt64(0, true); }
  readBigInt64BE(offset = 0) { return dataView(this, offset, 8).getBigInt64(0, false); }
}

// Node's static Buffer methods are enumerable. Wrappers such as safer-buffer
// copy this public surface with for-in, unlike ordinary class methods.
for (const name of Object.getOwnPropertyNames(Buffer)) {
  const descriptor = Object.getOwnPropertyDescriptor(Buffer, name);
  if (typeof descriptor.value === 'function')
    Object.defineProperty(Buffer, name, {...descriptor, enumerable: true});
}

// Node spells these methods both UInt and Uint.
Buffer.prototype.readUint8 = Buffer.prototype.readUInt8;
Buffer.prototype.readUint16LE = Buffer.prototype.readUInt16LE;
Buffer.prototype.readUint16BE = Buffer.prototype.readUInt16BE;
Buffer.prototype.readUint32LE = Buffer.prototype.readUInt32LE;
Buffer.prototype.readUint32BE = Buffer.prototype.readUInt32BE;
Buffer.prototype.readUintLE = Buffer.prototype.readUIntLE;
Buffer.prototype.readUintBE = Buffer.prototype.readUIntBE;
Buffer.prototype.writeUint8 = Buffer.prototype.writeUInt8;
Buffer.prototype.writeUint16LE = Buffer.prototype.writeUInt16LE;
Buffer.prototype.writeUint16BE = Buffer.prototype.writeUInt16BE;
Buffer.prototype.writeUint32LE = Buffer.prototype.writeUInt32LE;
Buffer.prototype.writeUint32BE = Buffer.prototype.writeUInt32BE;
Buffer.prototype.writeUintLE = Buffer.prototype.writeUIntLE;
Buffer.prototype.writeUintBE = Buffer.prototype.writeUIntBE;
Buffer.poolSize = 8192;
export { fromHex, fromBase64 };
const api = {Buffer, constants, kMaxLength, kStringMaxLength, from: Buffer.from, alloc: Buffer.alloc, concat: Buffer.concat, isBuffer: Buffer.isBuffer};
export default api;
