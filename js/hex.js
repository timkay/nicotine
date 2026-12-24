export function toHex(bytes) {
  const encode = Uint8Array.prototype.toHex;
  if (encode && bytes instanceof Uint8Array) return encode.call(bytes);
  let text = '';
  for (const byte of bytes) text += byte.toString(16).padStart(2, '0');
  return text;
}

// Callers select complete hexadecimal pairs according to their input format.
export function decodeHexPairs(text) {
  if (Uint8Array.fromHex) return Uint8Array.fromHex(text);
  const bytes = new Uint8Array(text.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}
