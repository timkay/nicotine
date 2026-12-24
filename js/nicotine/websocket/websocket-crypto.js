import { randomBytes } from '../../secure-random/random.js';
import { wide } from '../text.js';
import { base64 } from '../../base64.js';

import { AndroidCrypto } from './crypto-adapter.js';

// Native primitives for the local WebSocket handshake and private viewer URLs.
// SHA-1 is required by RFC 6455 here; it does not authenticate a remote server.
export class WebSocketCrypto {
  constructor(libc) {
    if (AndroidCrypto) return new AndroidCrypto();
    this.libc = libc;
    if (nicotine.platform === 'linux') this.glib = Native.library('libglib-2.0.so.0');
    else if (['macos', 'ios'].includes(nicotine.platform)) this.common = Native.library('/usr/lib/system/libcommonCrypto.dylib');
    else this.bcrypt = Native.library('bcrypt.dll');
  }
  token() {
    const bytes = randomBytes(32);
    return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  }
  accept(key) {
    const text = key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
    const bytes = Uint8Array.from(text, character => character.charCodeAt(0));
    const digest = new Uint8Array(20);
    if (this.glib) {
      const result = this.glib.ptr.g_compute_checksum_for_data(1, bytes.buffer, BigInt(bytes.length));
      if (Native.isNull(result)) throw Error('Cannot hash WebSocket handshake');
      try {
        const hex = this.libc.str.strncpy(new ArrayBuffer(41), result, 41n);
        for (let index = 0; index < digest.length; index++) digest[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16);
      } finally { this.glib.void.g_free(result); }
    } else if (this.common) {
      if (Native.isNull(this.common.ptr.CC_SHA1(bytes.buffer, bytes.length, digest.buffer))) throw Error('Cannot hash WebSocket handshake');
    } else {
      const output = new BigUint64Array(1);
      if (this.bcrypt.BCryptOpenAlgorithmProvider(output.buffer, wide('SHA1'), null, 0)) throw Error('Cannot open WebSocket hash provider');
      try {
        if (this.bcrypt.BCryptHash(output[0], null, 0, bytes.buffer, bytes.length, digest.buffer, digest.length)) throw Error('Cannot hash WebSocket handshake');
      } finally { this.bcrypt.BCryptCloseAlgorithmProvider(output[0], 0); }
    }
    return base64(digest.buffer);
  }
}
