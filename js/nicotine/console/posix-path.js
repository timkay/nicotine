import { encodeUTF8, writeUTF8 } from '../../utf8.js';

const escapedByte = /[\udc80-\udcff]/u;

// Escape malformed bytes as lone low surrogates while preserving valid characters.
export { decodeUTF8WithEscapedBytes as decodePosixPath } from '../../utf8.js';

export function encodePosixPath(path) {
  if (!escapedByte.test(path)) return encodeUTF8(path);
  const bytes = new Uint8Array(3 * path.length);
  let start = 0, written = 0;
  for (const match of path.matchAll(/[\udc80-\udcff]/gu)) {
    written += writeUTF8(path.slice(start, match.index), bytes.subarray(written));
    bytes[written++] = match[0].charCodeAt(0) & 255;
    start = match.index + 1;
  }
  written += writeUTF8(path.slice(start), bytes.subarray(written));
  return bytes.subarray(0, written);
}

export function nativePath(path) {
  if (typeof path !== 'string' || !escapedByte.test(path)) return path;
  return encodePosixPath(path + '\0').buffer;
}

export function nativePathPair(first, second) {
  const left = nativePath(first), right = nativePath(second);
  // A native binding always receives two strings or two buffer pointers.
  if (typeof left === typeof right) return [left, right];
  return [
    typeof left === 'string' ? encodeUTF8(left + '\0').buffer : left,
    typeof right === 'string' ? encodeUTF8(right + '\0').buffer : right,
  ];
}
