// OpenSSL EVP owns cipher state. Every final/error/destroy path frees it.
let library;
const crypto = () => library ||= Native.library('libcrypto.so.3');
const abandoned = new FinalizationRegistry(({api, context}) => {
  api.void.EVP_CIPHER_CTX_free(context);
});
export class Cipher {
  constructor(name, key, iv, encrypt, options = {}) {
    this.api = crypto();
    this.gcm = name.endsWith('-gcm');
    this.encrypt = encrypt;
    this.tagLength = options.authTagLength || 16;
    const cipher = this.api.ptr.EVP_get_cipherbyname(name);
    if (Native.isNull(cipher)) throw Error('Cipher is unavailable: ' + name);
    this.context = this.api.ptr.EVP_CIPHER_CTX_new();
    if (Native.isNull(this.context)) { this.context = null; throw Error('Cannot allocate cipher context'); }
    try {
      if (this.gcm) {
        this.check(this.api.EVP_CipherInit_ex(this.context, cipher, null, null, null, encrypt ? 1 : 0));
        this.check(this.api.EVP_CIPHER_CTX_ctrl(this.context, 0x9, iv.byteLength, null));
        this.check(this.api.EVP_CipherInit_ex(this.context, null, null, key, iv, encrypt ? 1 : 0));
      } else this.check(this.api.EVP_CipherInit_ex(this.context, cipher, null, key, iv, encrypt ? 1 : 0));
    }
    catch (error) { this.close(); throw error; }
    abandoned.register(this, {api: this.api, context: this.context}, this);
  }
  check(status) {
    if (status !== 1) { this.close(); throw Error('Native cipher operation failed'); }
  }
  padding(value) { this.check(this.api.EVP_CIPHER_CTX_set_padding(this.context, value ? 1 : 0)); }
  setAAD(bytes) {
    const size = new Int32Array(1);
    this.check(this.api.EVP_CipherUpdate(this.context, null, size.buffer, bytes, bytes.byteLength));
  }
  setAuthTag(bytes) {
    this.check(this.api.EVP_CIPHER_CTX_ctrl(this.context, 0x11, bytes.byteLength, bytes));
  }
  update(bytes) {
    const output = new ArrayBuffer(bytes.byteLength + 16), size = new Int32Array(1);
    this.check(this.api.EVP_CipherUpdate(this.context, output, size.buffer, bytes, bytes.byteLength));
    return new Uint8Array(output, 0, size[0]);
  }
  final() {
    const output = new ArrayBuffer(32), size = new Int32Array(1);
    try {
      this.check(this.api.EVP_CipherFinal_ex(this.context, output, size.buffer));
      if (this.gcm && this.encrypt) {
        this.tag = new Uint8Array(this.tagLength);
        this.check(this.api.EVP_CIPHER_CTX_ctrl(this.context, 0x10, this.tagLength, this.tag.buffer));
      }
      return new Uint8Array(output, 0, size[0]);
    } finally { this.close(); }
  }
  close() {
    abandoned.unregister(this);
    if (this.context) { this.api.void.EVP_CIPHER_CTX_free(this.context); this.context = null; }
  }
}
