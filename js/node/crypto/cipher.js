import { Cipher as NativeCipher } from './adapter/adapter.js';
import { Buffer } from '../buffer.js';
import { arrayBuffer, asBytes } from '../data.js';
import { Transform } from '../stream.js';
import { NodeError } from '../errors.js';

const algorithms = ['aes-128-ctr', 'aes-192-ctr', 'aes-256-ctr',
  'aes-128-cbc', 'aes-192-cbc', 'aes-256-cbc', 'aes-128-gcm', 'aes-192-gcm', 'aes-256-gcm'];

export function getCiphers() {
  return ['linux', 'windows', 'macos'].includes(nicotine.platform)
    ? algorithms.filter(name => nicotine.platform === 'linux' || !name.endsWith('-gcm')) : [];
}
class CipherStream extends Transform {
  constructor(name, key, iv, encrypt, options = {}) {
    super(options);
    if (!getCiphers().includes(name)) throw new NodeError('ERR_CRYPTO_UNKNOWN_CIPHER', 'Unsupported cipher: ' + name);
    this.gcm = name.endsWith('-gcm');
    this.encrypt = encrypt;
    this.tagLength = options.authTagLength;
    if (this.gcm && this.tagLength !== undefined && ![4, 8, 12, 13, 14, 15, 16].includes(this.tagLength))
      throw new NodeError('ERR_CRYPTO_INVALID_AUTH_TAG', 'Invalid authentication tag length');
    const secret = asBytes(key), vector = asBytes(iv);
    if (secret.length !== Number(name.split('-')[1]) / 8)
      throw new NodeError('ERR_CRYPTO_INVALID_KEYLEN', 'Invalid key length');
    if (this.gcm ? !vector.length : vector.length !== 16) throw new NodeError('ERR_CRYPTO_INVALID_IV', 'Invalid initialization vector');
    this.nativeCipher = new NativeCipher(name, arrayBuffer(secret), arrayBuffer(vector), encrypt, options);
    this.complete = false;
    this.updated = false;
  }
  checkActive() {
    if (this.complete || this.destroyed || !this.nativeCipher.context)
      throw new NodeError('ERR_CRYPTO_INVALID_STATE', 'Cipher is no longer active');
  }
  setAutoPadding(value = true) { this.checkActive(); this.nativeCipher.padding(value); return this; }
  setAAD(data) {
    this.checkActive();
    if (!this.gcm || this.updated) throw new NodeError('ERR_CRYPTO_INVALID_STATE', 'Cannot set additional authenticated data');
    this.nativeCipher.setAAD(arrayBuffer(asBytes(data)));
    return this;
  }
  setAuthTag(data) {
    this.checkActive();
    if (!this.gcm || this.encrypt || this.tagSet) throw new NodeError('ERR_CRYPTO_INVALID_STATE', 'Cannot set authentication tag');
    const tag = asBytes(data);
    if (![4, 8, 12, 13, 14, 15, 16].includes(tag.length) || (this.tagLength !== undefined && tag.length !== this.tagLength))
      throw new NodeError('ERR_CRYPTO_INVALID_AUTH_TAG', 'Invalid authentication tag length');
    this.nativeCipher.setAuthTag(arrayBuffer(tag));
    this.tagSet = true;
    return this;
  }
  getAuthTag() {
    if (!this.gcm || !this.encrypt || !this.complete || !this.nativeCipher.tag)
      throw new NodeError('ERR_CRYPTO_INVALID_STATE', 'Authentication tag is not available');
    return Buffer.from(this.nativeCipher.tag);
  }
  update(data, inputEncoding, outputEncoding) {
    this.checkActive();
    this.updated = true;
    const bytes = typeof data === 'string' ? Buffer.from(data, inputEncoding || 'utf8') : asBytes(data);
    const output = Buffer.from(this.nativeCipher.update(arrayBuffer(bytes)));
    return outputEncoding ? output.toString(outputEncoding) : output;
  }
  final(outputEncoding) {
    this.checkActive();
    this.complete = true;
    const output = Buffer.from(this.nativeCipher.final());
    return outputEncoding ? output.toString(outputEncoding) : output;
  }
  _transform(chunk, encoding, callback) {
    try { callback(null, this.update(chunk)); } catch (error) { callback(error); }
  }
  _flush(callback) {
    try { callback(null, this.final()); } catch (error) { callback(error); }
  }
  _destroy(error, callback) { this.nativeCipher.close(); callback(error); }
}
export function createCipheriv(name, key, iv, options) { return new CipherStream(name, key, iv, true, options); }
export function createDecipheriv(name, key, iv, options) { return new CipherStream(name, key, iv, false, options); }
