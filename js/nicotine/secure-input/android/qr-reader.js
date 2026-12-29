import {decodeQR} from '../qr/decode.js';
import {decodeStrictUTF8} from '../../../utf8.js';

// Both Android camera previews and still images supply a single brightness plane.
// The decoder reads only the first plane of I420. QuickJS has no DOM TextDecoder.
export function readQR(width, height, data) {
  return decodeQR({width, height, data}, {
    format:'I420',
    textDecoder: bytes => decodeStrictUTF8(bytes),
  });
}

export function previewQR(width, height, bytes) {
  try {
    return readQR(width, height, Uint8Array.from(bytes));
  } catch (error) {
    // The scanner retries frames with no code or an incomplete symbol.
    if (/^(finder|data|dimension|format|alignment|rs|timing|version)$/.test(error.message)) return null;
    throw error;
  }
}

export function addPixels(plane, offset, pixels, count) {
  for (let i = 0; i < count; i++) {
    const argb = pixels[i];
    plane[offset + i] = ((argb >> 16 & 255) + 2 * (argb >> 8 & 255) + (argb & 255)) >> 2;
  }
}
