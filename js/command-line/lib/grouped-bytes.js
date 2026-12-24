import { joinBytes } from '../../bytes.js';

// Yield complete groups as soon as they arrive. Only the final block may
// end with a short group, so encoders can apply padding exactly once.
export function* groupedBytes(chunks, groupSize) {
  let tail, used = 0;
  for (const chunk of chunks) {
    let bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    if (used) {
      if (used + bytes.length < groupSize) {
        tail.set(bytes, used);
        used += bytes.length;
        continue;
      }
      bytes = joinBytes([tail.subarray(0, used), bytes]);
    }
    used = bytes.length % groupSize;
    const end = bytes.length - used;
    if (used) {
      tail ??= new Uint8Array(groupSize);
      tail.set(bytes.subarray(end));
    }
    if (end) yield bytes.subarray(0, end);
  }
  if (used) yield tail.subarray(0, used);
}
