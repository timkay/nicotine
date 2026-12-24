export function copy(libc, pointer, length) {
  if (!Number.isSafeInteger(length) || length < 0 || length > 16777216)
    throw Error('Invalid native data size');
  const buffer = new ArrayBuffer(length);
  if (length) libc.ptr.memcpy(buffer, pointer, BigInt(length));
  return buffer;
}

export function boundedText(libc, pointer, maximum = 8192) {
  if (Native.isNull(pointer)) return '';
  const length = Number(libc.u64.strnlen(pointer, BigInt(maximum)));
  let text = '';
  for (const byte of new Uint8Array(copy(libc, pointer, length))) text += String.fromCharCode(byte);
  try {
    return decodeURIComponent(escape(text));
  } catch (_) {
    return text;
  }
}
