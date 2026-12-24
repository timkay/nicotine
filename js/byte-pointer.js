// Native calls receive the start of a byte range and a separate byte count.
export function bytePointer(bytes, offset = 0) {
  const start = bytes.byteOffset + offset;
  return start ? Native.pointer(Native.address(bytes.buffer) + BigInt(start)) : bytes.buffer;
}
