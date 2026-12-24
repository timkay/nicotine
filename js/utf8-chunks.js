import { decodeUTF8 } from './utf8.js';
import { joinBytes } from './bytes.js';

export function utf8Tail(bytes) {
  // Hold structurally incomplete sequences until the next read. The UTF-8
  // decoder applies validity and replacement rules when the sequence ends.
  for (let start = Math.max(0, bytes.length - 3); start < bytes.length; start++) {
    const lead = bytes[start];
    const width = lead >= 0xc0 && lead <= 0xdf ? 2 : lead >= 0xe0 && lead <= 0xef ? 3 :
      lead >= 0xf0 && lead <= 0xf7 ? 4 : 0;
    if (!width || bytes.length - start >= width) continue;
    let valid = true;
    for (let index = start + 1; index < bytes.length; index++) {
      if (bytes[index] < 0x80 || bytes[index] > 0xbf) { valid = false; break; }
    }
    if (valid) return bytes.length - start;
  }
  return 0;
}

export function* decodeUTF8Chunks(chunks, decode = decodeUTF8) {
  let pending;
  for (const chunk of chunks) {
    let bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    if (pending) bytes = joinBytes([pending, bytes]);
    const end = bytes.length - utf8Tail(bytes);
    pending = end === bytes.length ? undefined : Uint8Array.from(bytes.subarray(end));
    if (end) yield decode(bytes.subarray(0, end));
  }
  if (pending) yield decode(pending);
}
