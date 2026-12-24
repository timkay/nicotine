import { Buffer } from './buffer.js';

// Decode the bytes of the caller's view synchronously. Each decoder copies
// the short unfinished suffix before returning control to the caller.
export function decoderInput(input, pending) {
  const bytes = ArrayBuffer.isView(input)
    ? new Buffer(input.buffer, input.byteOffset, input.byteLength)
    : Buffer.from(input);
  return pending?.length ? Buffer.concat([pending, bytes]) : bytes;
}
