import { repeatBytes } from '../../repeat-bytes.js';

// The destination is contiguous. The history may wrap or overlap the bytes
// being written, in which case each new byte becomes available to the match.
export function copyMatch(bytes, start, distance, count) {
  let source = start - distance;
  if (source < 0) source += bytes.length;
  if (distance === 1) {
    bytes.fill(bytes[source], start, start + count);
  } else if (distance >= count && source + count <= bytes.length) {
    bytes.copyWithin(start, source, source + count);
  } else if (distance < count && source + distance <= bytes.length) {
    bytes.copyWithin(start, source, source + distance);
    repeatBytes(bytes, start, distance, count);
  } else {
    for (let at = start; at < start + count; at++) {
      bytes[at] = bytes[source++];
      if (source === bytes.length) source = 0;
    }
  }
}
