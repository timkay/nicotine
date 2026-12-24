// glibc exposes the kernel random source through getentropy.
export function fill(bytes) {
  const libc = Native.library('libc.so.6');
  for (let offset = 0; offset < bytes.length; offset += 256) {
    // getentropy accepts at most 256 bytes per call.
    const part = new Uint8Array(Math.min(256, bytes.length - offset));
    if (libc.getentropy(part.buffer, BigInt(part.length)))
      throw Error('Cannot obtain operating-system randomness');
    bytes.set(part, offset);
  }
}
