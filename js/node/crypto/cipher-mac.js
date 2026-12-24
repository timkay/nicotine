// CommonCrypto owns AES state; all exits release the cryptor.
let api;
const abandoned = new FinalizationRegistry(context => api.CCCryptorRelease(context));
export class Cipher {
  constructor(name, key, iv, encrypt) {
    api ||= Native.library('/usr/lib/system/libcommonCrypto.dylib');
    this.ctr = name.endsWith('-ctr');
    this.autoPadding = true;
    this.pending = new Uint8Array(0);
    const slot = new BigUint64Array(1);
    const status = api.CCCryptorCreateWithMode(encrypt ? 0 : 1, this.ctr ? 4 : 2,
      0, 0, iv, key, BigInt(key.byteLength), null, 0n, 0, this.ctr ? 2 : 0, slot.buffer);
    if (status) throw Error('CommonCrypto AES initialization failed: ' + status);
    this.context = slot[0];
    this.encrypt = encrypt;
    abandoned.register(this, this.context, this);
  }
  padding(value) { this.autoPadding = !!value; }
  update(bytes) {
    let input = new Uint8Array(this.pending.length + bytes.byteLength);
    input.set(this.pending); input.set(new Uint8Array(bytes), this.pending.length);
    let size = input.length;
    if (!this.ctr) {
      size = Math.floor(size / 16) * 16;
      if (!this.encrypt && this.autoPadding && size === input.length && size) size -= 16;
    }
    this.pending = input.slice(size);
    if (!size) return new Uint8Array(0);
    const output = new ArrayBuffer(size + 16), moved = new BigUint64Array(1);
    const status = api.CCCryptorUpdate(this.context, input.buffer, BigInt(size), output, BigInt(output.byteLength), moved.buffer);
    if (status) { this.close(); throw Error('CommonCrypto AES update failed: ' + status); }
    return new Uint8Array(output, 0, Number(moved[0]));
  }
  final() {
    try {
      if (this.ctr) return new Uint8Array(0);
      let tail = this.pending;
      this.pending = new Uint8Array(0);
      if (this.autoPadding && this.encrypt) {
        const padded = new Uint8Array(16); padded.fill(16 - tail.length); padded.set(tail); tail = padded;
      } else if (tail.length % 16) throw Error('Invalid AES block length');
      // Flush the final block with padding disabled in the native cryptor.
      const padding = this.autoPadding; this.autoPadding = false;
      let output = this.update(tail.buffer);
      if (padding && !this.encrypt) {
        const count = output[output.length - 1];
        let invalid = !count || count > 16 || !output.length;
        for (let i = 1; i <= 16; i++) invalid |= i <= count && output[output.length - i] !== count;
        if (invalid) throw Error('Invalid AES padding');
        output = output.slice(0, output.length - count);
      }
      return output;
    } finally { this.close(); }
  }
  close() { abandoned.unregister(this); if (this.context) api.CCCryptorRelease(this.context); this.context = null; }
}
