// Used by the zlib trailer and the lzop header.
export function adler32(bytes) {
  let a = 1, b = 0;
  for (let start = 0; start < bytes.length; start += 2048) {
    // Both sums stay within signed 32-bit range until the next reduction.
    const end = Math.min(start + 2048, bytes.length);
    for (let i = start; i < end; i++) {
      a += bytes[i];
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}
