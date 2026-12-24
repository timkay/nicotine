import { asBytes, arrayBuffer } from './data.js';
import { NodeError } from './errors.js';

let crypto, windows, mac;
export function timingSafeEqual(left, right) {
  for (const value of [left, right]) {
    if (!(value instanceof ArrayBuffer) && !ArrayBuffer.isView(value))
      throw new NodeError('ERR_INVALID_ARG_TYPE', 'Expected binary data');
  }
  const a = asBytes(left), b = asBytes(right);
  if (a.byteLength !== b.byteLength) {
    const error = new RangeError('Input buffers must have the same byte length');
    error.code = 'ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH';
    throw error;
  }
  if (!a.byteLength) return true;
  if (nicotine.platform === 'macos') {
    mac ||= Native.library('/usr/lib/libSystem.B.dylib');
    return mac.timingsafe_bcmp(arrayBuffer(a), arrayBuffer(b), BigInt(a.byteLength)) === 0;
  }
  if (nicotine.platform === 'windows') {
    // External OpenSSL 3 is required for this operation; Windows CNG handles
    // AES, RSA and ECDH without it. No native library is bundled.
    windows ||= Native.library('libcrypto-3-x64.dll');
    return windows.CRYPTO_memcmp(arrayBuffer(a), arrayBuffer(b), BigInt(a.byteLength)) === 0;
  }
  if (nicotine.platform !== 'linux')
    throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'Native constant-time comparison is not implemented on this platform');
  crypto ||= Native.library('libcrypto.so.3');
  return crypto.CRYPTO_memcmp(arrayBuffer(a), arrayBuffer(b), BigInt(a.byteLength)) === 0;
}
