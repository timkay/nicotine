import {toHex} from '../hex.js';
import {bytePointer} from '../byte-pointer.js';

const adapter = typeof Native === 'undefined' || typeof nicotine === 'undefined'
  ? null : (await import('./adapter.js')).adapter;

// CommonCrypto keeps its state in a JS-owned ArrayBuffer. OpenSSL and CNG
// allocate handles, which also need releasing if a Node hash is abandoned.
const abandoned = adapter?.release ? new FinalizationRegistry(adapter.release) : null;

class DesktopSHA2 {
  constructor(bits) {
    this.bits = bits;
    this.context = adapter.create(bits);
    abandoned?.register(this, this.context, this);
  }

  update(input) {
    if (this.context === null) throw Error('SHA-' + this.bits + ' context is closed');
    try {
      const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
      // Simple FFI number arguments are signed 32-bit. Chunk a single very
      // large view so all three backends can consume its full length.
      for (let offset = 0; offset < bytes.length; offset += 0x7fffffff) {
        const size = Math.min(bytes.length - offset, 0x7fffffff);
        if (!adapter.update(this.context, bytePointer(bytes, offset), size))
          throw Error('Cannot update SHA-' + this.bits);
      }
    } catch (error) { this.close(); throw error; }
  }

  digest() {
    if (this.context === null) throw Error('SHA-' + this.bits + ' context is closed');
    try {
      const output = new Uint8Array(this.bits / 8);
      if (!adapter.finish(this.context, output.buffer)) throw Error('Cannot finish SHA-' + this.bits);
      return toHex(output);
    } finally { this.close(); }
  }

  close() {
    if (this.context === null) return;
    abandoned?.unregister(this);
    adapter.release?.(this.context);
    this.context = null;
  }
}

const portable = adapter ? null : await import('./portable.js');

function digestType(bits) {
  if (portable) return portable['SHA' + bits];
  return class extends DesktopSHA2 {
    constructor() { super(bits); }
  };
}

export const SHA256 = digestType(256);
export const SHA512 = digestType(512);
