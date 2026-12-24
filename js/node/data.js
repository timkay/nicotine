import { decodeBase64Quartets, tryPaddedBase64 } from '../base64-decode.js';
import { decodeHexPairs } from '../hex.js';
import { decodeUTF8 } from '../utf8.js';
import { bytesOf, bufferOf } from '../bytes.js';
import { NodeError } from './errors.js';

export function asBytes(value) {
  if (typeof value === 'string') return bytesOf(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new NodeError('ERR_INVALID_ARG_TYPE', 'Expected a string or binary data');
}

export function textFrom(bytes) { return decodeUTF8(bytes); }

export function arrayBuffer(bytes) { return bufferOf(bytes); }

export { toHex } from '../hex.js';

export function fromHex(text) {
  if (typeof text !== 'string' || text.length % 2 || /[^0-9a-fA-F]/.test(text))
    throw new NodeError('ERR_INVALID_ARG_VALUE', 'bad hex');
  return decodeHexPairs(text);
}

export { base64 as toBase64 } from '../base64.js';

export function fromBase64(text) {
  const value = String(text);
  const padded = tryPaddedBase64(value);
  if (padded) return padded;
  const clean = value.replace(/\s+/g, '');
  if (clean.length % 4 || /[^A-Za-z0-9+/=]/.test(clean)) throw new NodeError('ERR_INVALID_ARG_VALUE', 'bad base64');

  // This helper historically accepted '=' inside quartets. Decode those
  // sextets as zero, then omit each byte suppressed by a padding character.
  const bytes = decodeBase64Quartets(clean.replace(/=/g, 'A'));
  let size = 0;
  for (let i = 0, at = 0; i < clean.length; i += 4, at += 3) {
    bytes[size++] = bytes[at];
    if (clean[i + 2] !== '=') bytes[size++] = bytes[at + 1];
    if (clean[i + 3] !== '=') bytes[size++] = bytes[at + 2];
  }
  return size === bytes.length ? bytes : bytes.slice(0, size);
}

export function decodeText(value, encoding = 'utf8') {
  if (encoding === 'utf8' || encoding === 'utf-8') return typeof value === 'string' ? bytesOf(value) : asBytes(value);
  if (typeof value !== 'string') return asBytes(value);
  if (encoding === 'hex') return fromHex(value);
  if (encoding === 'base64') return fromBase64(value);
  throw new NodeError('ERR_UNKNOWN_ENCODING', String(encoding));
}
