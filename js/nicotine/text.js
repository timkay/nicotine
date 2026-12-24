import { decodeUTF8 } from '../utf8.js';

// Native text and memory helpers; UTF-8 policy is shared with console and Node I/O.
export function outputPointer(buffer) {
  return Native.pointer(new DataView(buffer).getBigUint64(0, true));
}

export function memoryReader(library) {
  return (pointer, length, offset = 0) => {
    const buffer = new ArrayBuffer(length);
    library.void.memcpy(buffer, Native.pointer(Native.address(pointer) + BigInt(offset)), BigInt(length));
    return buffer;
  };
}

export function utf8(buffer) {
  return decodeUTF8(buffer);
}

export function utf8CString(buffer) {
  const bytes = new Uint8Array(buffer);
  const end = bytes.indexOf(0);
  return decodeUTF8(end < 0 ? bytes : bytes.subarray(0, end));
}

export function wide(text) {
  const buffer = new Uint16Array(text.length + 1);
  for (let index = 0; index < text.length; index++) buffer[index] = text.charCodeAt(index);
  return buffer.buffer;
}

export function wideText(buffer) {
  const values = new Uint16Array(buffer);
  const zero = values.indexOf(0), end = zero < 0 ? values.length : zero;
  let text = '';
  for (let offset = 0; offset < end; offset += 4096)
    text += String.fromCharCode(...values.subarray(offset, Math.min(end, offset + 4096)));
  return text;
}
