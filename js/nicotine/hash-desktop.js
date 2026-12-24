import { wide } from './text.js';

// Use libraries already supplied by each desktop stack.
export function sha256(buffer) {
  if (nicotine.platform === 'linux') {
    const glib = Native.library('libglib-2.0.so.0');
    const pointer = glib.ptr.g_compute_checksum_for_data(2, buffer, BigInt(buffer.byteLength));
    if (Native.isNull(pointer)) throw Error('Cannot hash download');
    try { return Native.library('libc.so.6').str.strncpy(new ArrayBuffer(65), pointer, 65n); }
    finally { glib.void.g_free(pointer); }
  }
  const digest = new Uint8Array(32);
  if (nicotine.platform === 'macos' || nicotine.platform === 'ios') {
    const crypto = Native.library('/usr/lib/system/libcommonCrypto.dylib');
    if (Native.isNull(crypto.ptr.CC_SHA256(buffer, buffer.byteLength, digest.buffer))) throw Error('Cannot hash download');
  } else {
    const crypto = Native.library('bcrypt.dll'), provider = new BigUint64Array(1);
    if (crypto.BCryptOpenAlgorithmProvider(provider.buffer, wide('SHA256'), null, 0)) throw Error('Cannot open SHA-256 provider');
    try {
      if (crypto.BCryptHash(provider[0], null, 0, buffer, buffer.byteLength, digest.buffer, digest.length)) throw Error('Cannot hash download');
    } finally { crypto.BCryptCloseAlgorithmProvider(provider[0], 0); }
  }
  return [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
