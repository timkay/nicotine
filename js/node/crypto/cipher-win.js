// Windows CNG performs AES; JavaScript manages stream buffering and CTR counters.
import {wide} from '../../nicotine/text.js';
let library;
const bcrypt = () => library ||= Native.library('bcrypt.dll');
export const algorithms = ['aes-128-ctr', 'aes-192-ctr', 'aes-256-ctr',
  'aes-128-cbc', 'aes-192-cbc', 'aes-256-cbc'];
function check(status) { if (status !== 0) throw Error('Windows cipher failed: 0x' + (status >>> 0).toString(16)); }
function release({api, key, provider}) {
  if (key) api.BCryptDestroyKey(key);
  if (provider) api.BCryptCloseAlgorithmProvider(provider, 0);
}
const abandoned = new FinalizationRegistry(release);
function combine(a, b) {
  const result = new Uint8Array(a.length + b.length);
  result.set(a); result.set(b, a.length); return result;
}
export class Cipher {
  constructor(name, key, iv, encrypt) {
    this.api = bcrypt();
    this.context = 0n;
    this.provider = 0n;
    this.encrypt = encrypt;
    this.ctr = name.endsWith('-ctr');
    this.autoPadding = true;
    this.pending = new Uint8Array();
    this.iv = new Uint8Array(iv.slice(0));
    this.keystream = new Uint8Array();
    this.keystreamOffset = 0;
    const output = new BigUint64Array(1);
    try {
      check(this.api.BCryptOpenAlgorithmProvider(output.buffer, wide('AES'), null, 0));
      this.provider = output[0];
      const mode = wide(this.ctr ? 'ChainingModeECB' : 'ChainingModeCBC');
      check(this.api.BCryptSetProperty(this.provider, wide('ChainingMode'), mode, mode.byteLength, 0));
      check(this.api.BCryptGenerateSymmetricKey(this.provider, output.buffer, null, 0, key, key.byteLength, 0));
      this.context = output[0];
      abandoned.register(this, {api: this.api, key: this.context, provider: this.provider}, this);
    } catch (error) { this.close(); throw error; }
  }
  padding(value) { this.autoPadding = value; }
  blocks(bytes, encrypt) {
    const output = new Uint8Array(bytes.length), written = new Uint32Array(1);
    const iv = this.ctr ? null : this.iv.buffer;
    const args = [this.context, bytes.buffer, bytes.length, null, iv, this.ctr ? 0 : 16,
      output.buffer, output.length, written.buffer, 0];
    check(encrypt ? this.api.BCryptEncrypt(...args) : this.api.BCryptDecrypt(...args));
    if (written[0] !== bytes.length) throw Error('Unexpected Windows AES output length');
    return output;
  }
  update(buffer) {
    try {
      const bytes = new Uint8Array(buffer);
      if (this.ctr) {
        const output = new Uint8Array(bytes.length);
        for (let at = 0; at < bytes.length; at++) {
          if (this.keystreamOffset === this.keystream.length) {
            this.keystream = this.blocks(this.iv, true);
            this.keystreamOffset = 0;
            for (let i = 15; i >= 0; i--) { this.iv[i]++; if (this.iv[i]) break; }
          }
          output[at] = bytes[at] ^ this.keystream[this.keystreamOffset++];
        }
        return output;
      }
      this.pending = combine(this.pending, bytes);
      let length = this.pending.length - this.pending.length % 16;
      if (!this.encrypt && this.autoPadding && length) length -= 16;
      if (!length) return new Uint8Array();
      const output = this.blocks(this.pending.slice(0, length), this.encrypt);
      this.pending = this.pending.slice(length);
      return output;
    } catch (error) { this.close(); throw error; }
  }
  final() {
    try {
      if (this.ctr) return new Uint8Array();
      let bytes = this.pending;
      if (this.encrypt && this.autoPadding) {
        const count = 16 - bytes.length % 16;
        bytes = combine(bytes, new Uint8Array(count).fill(count));
      }
      if (bytes.length % 16) throw Error('AES input is not block aligned');
      let output = bytes.length ? this.blocks(bytes, this.encrypt) : new Uint8Array();
      if (!this.encrypt && this.autoPadding) {
        const count = output[output.length - 1];
        let invalid = !output.length || count < 1 || count > 16;
        for (let i = 1; i <= 16 && i <= output.length; i++)
          if (i <= count && output[output.length - i] !== count) invalid = true;
        if (invalid) throw Error('Invalid AES padding');
        output = output.slice(0, output.length - count);
      }
      return output;
    } finally { this.close(); }
  }
  close() {
    abandoned.unregister(this);
    release({api: this.api, key: this.context, provider: this.provider});
    this.context = this.provider = 0n;
    this.pending = this.keystream = new Uint8Array();
  }
}
