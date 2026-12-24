import { getCurves, createECDH } from '../../crypto/ecdh.js';
export { getCurves, createECDH };
import { sign, verify, createSign, createVerify } from '../../crypto/sign.js';
export { sign, verify, createSign, createVerify };
import { getCiphers, createCipheriv, createDecipheriv } from '../../crypto/cipher.js';
export { getCiphers, createCipheriv, createDecipheriv };
import { timingSafeEqual } from '../../crypto-compare.js';
export { timingSafeEqual };
import { MD5, SHA1 } from '../../../command-line/lib/hash.js';
import { SHA256, SHA512 } from '../../../sha2/stream.js';
import { asBytes, fromHex } from '../../data.js';
import { host } from '../host.js';
import { Buffer } from '../../buffer.js';
import { register } from '../registry.js';

const HASHES = {md5: MD5, sha1: SHA1, sha256: SHA256, sha512: SHA512};

export function getHashes() { return Object.keys(HASHES); }

export function createHash(algorithm) {
  const Type = HASHES[String(algorithm).toLowerCase()];
  if (!Type) throw new Error('Digest method not supported');
  const hash = new Type();
  let done = false;
  return {
    update(data, encoding) {
      if (done) throw new Error('Digest already called');
      const bytes = typeof data === 'string' && encoding ? Buffer.from(data, encoding) : asBytes(data);
      hash.update(bytes);
      return this;
    },
    digest(encoding) {
      if (done) throw new Error('Digest already called');
      done = true;
      const hex = hash.digest();
      if (encoding === 'hex') return hex;
      const bytes = Buffer.from(fromHex(hex));
      if (encoding === 'base64') return bytes.toString('base64');
      if (encoding === undefined) return bytes;
      return bytes.toString(encoding);
    },
  };
}

export function createHmac(algorithm, key, options = {}) {
  const name = String(algorithm).toLowerCase();
  if (!HASHES[name]) throw new Error('Digest method not supported');
  const blockSize = name === 'sha512' ? 128 : 64;
  let secret = typeof key === 'string' ? Buffer.from(key, options.encoding || 'utf8') : asBytes(key);
  if (secret.length > blockSize) secret = createHash(name).update(secret).digest();
  const innerPad = new Uint8Array(blockSize).fill(0x36);
  const outerPad = new Uint8Array(blockSize).fill(0x5c);
  for (let index = 0; index < secret.length; index++) {
    innerPad[index] ^= secret[index];
    outerPad[index] ^= secret[index];
  }
  const inner = createHash(name).update(innerPad);
  let done = false;
  return {
    update(data, encoding) {
      if (done) throw new Error('Digest already called');
      inner.update(data, encoding);
      return this;
    },
    digest(encoding) {
      if (done) return encoding ? '' : Buffer.alloc(0);
      done = true;
      return createHash(name).update(outerPad).update(inner.digest()).digest(encoding);
    },
  };
}

export function randomBytes(size) {
  if (!Number.isInteger(size) || size < 0 || size > 65536) throw new Error('Invalid random byte count');
  const bytes = new Uint8Array(size);
  let offset = 0;
  while (offset < size) {
    const count = Math.min(256, size - offset);
    bytes.set(host().randomBytes(count), offset);
    offset += count;
  }
  return Buffer.from(bytes);
}

export function randomFillSync(buffer, offset = 0, size) {
  if (!(buffer instanceof ArrayBuffer) && !ArrayBuffer.isView(buffer))
    throw new TypeError('Expected an ArrayBuffer or view');
  const unit = buffer.BYTES_PER_ELEMENT || 1;
  const length = buffer.byteLength / unit;
  size ??= length - offset;
  if (!Number.isInteger(offset) || !Number.isInteger(size) || offset < 0 || size < 0 || offset + size > length)
    throw new RangeError('Invalid random fill range');
  const bytes = new Uint8Array(buffer.buffer || buffer, (buffer.byteOffset || 0) + offset * unit, size * unit);
  for (let at = 0; at < bytes.length; at += 65536)
    bytes.set(randomBytes(Math.min(65536, bytes.length - at)), at);
  return buffer;
}

export function randomUUID() {
  const bytes = randomBytes(16);
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytes.toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export function randomInt(min, max, callback) {
  if (typeof max === 'function') { callback = max; max = undefined; }
  if (max === undefined) { max = min; min = 0; }
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || max <= min || max - min >= 2 ** 48)
    throw new RangeError('Invalid randomInt range');
  const range = max - min, ceiling = 2 ** 48 - (2 ** 48 % range);
  let value;
  do { value = randomBytes(6).readUIntBE(0, 6); } while (value >= ceiling);
  const result = min + value % range;
  if (callback !== undefined) {
    if (typeof callback !== 'function') throw new TypeError('callback must be a function');
    Promise.resolve().then(() => callback(null, result));
  } else return result;
}

const api = {getCurves, createECDH, sign, verify, createSign, createVerify, getHashes, getCiphers, createCipheriv, createDecipheriv, timingSafeEqual, randomInt, createHmac, createHash, randomBytes, randomFillSync, randomUUID};
export default api;
register('crypto', api);
