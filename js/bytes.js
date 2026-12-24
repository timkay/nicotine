import { encodeUTF8, decodeStrictUTF8 } from './utf8.js';
import { latin1 } from './latin1.js';

// Byte-oriented filters deliberately use C-locale semantics on every OS.
export function bytesOf(text) {
  return encodeUTF8(text);
}

// Console QuickJS has no TextDecoder. This is the inverse of bytesOf.
export function textOf(value) {
  const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : value;
  try { return decodeStrictUTF8(bytes); }
  catch (error) {
    // Byte-oriented filters preserve the entire original byte string if any
    // part of the input is malformed UTF-8.
    if (!(error instanceof URIError)) throw error;
    return latin1(bytes);
  }
}

export function bufferOf(bytes) {
  if (bytes instanceof ArrayBuffer) return bytes;
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes.buffer : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}
export function joinBytes(chunks, length = chunks.reduce((sum, chunk) => sum + chunk.length, 0)) {
  const output = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
  return output;
}
