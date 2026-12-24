let library;
const crypto = () => library ||= Native.library('libcrypto.so.3');

function readKey(api, bytes, publicKey) {
  const bio = api.ptr.BIO_new_mem_buf(bytes, bytes.byteLength);
  if (Native.isNull(bio)) throw Error('Cannot allocate key reader');
  try {
    // The shared no-op password callback refuses encrypted keys without ever
    // prompting on stdin. Passphrase support is deliberately separate.
    return publicKey ? api.ptr.PEM_read_bio_PUBKEY(bio, null, undefined, null)
      : api.ptr.PEM_read_bio_PrivateKey(bio, null, undefined, null);
  } finally { api.BIO_free(bio); }
}

export function signature(algorithm, bytes, keyBytes, signatureBytes) {
  const api = crypto();
  const verifying = signatureBytes !== undefined;
  let key = readKey(api, keyBytes, verifying);
  if (Native.isNull(key) && verifying) key = readKey(api, keyBytes, false);
  if (Native.isNull(key)) throw Error('Cannot read unencrypted PEM key');
  let context = null;
  try {
    const digest = algorithm === null ? null : api.ptr.EVP_get_digestbyname(algorithm);
    if (algorithm !== null && Native.isNull(digest)) throw Error('Unknown signature digest');
    context = api.ptr.EVP_MD_CTX_new();
    if (Native.isNull(context)) throw Error('Cannot allocate signature context');
    if (verifying) {
      if (api.EVP_DigestVerifyInit(context, null, digest, null, key) !== 1) throw Error('Cannot initialize verification');
      const result = api.EVP_DigestVerify(context, signatureBytes, BigInt(signatureBytes.byteLength), bytes, BigInt(bytes.byteLength));
      if (result < 0) throw Error('Native signature verification failed');
      return result === 1;
    }
    if (api.EVP_DigestSignInit(context, null, digest, null, key) !== 1) throw Error('Cannot initialize signing');
    const size = new BigUint64Array(1);
    if (api.EVP_DigestSign(context, null, size.buffer, bytes, BigInt(bytes.byteLength)) !== 1) throw Error('Cannot size signature');
    if (size[0] > 1024n * 1024n) throw Error('Signature exceeds supported size');
    const output = new ArrayBuffer(Number(size[0]));
    if (api.EVP_DigestSign(context, output, size.buffer, bytes, BigInt(bytes.byteLength)) !== 1) throw Error('Cannot sign data');
    return new Uint8Array(output, 0, Number(size[0]));
  } finally {
    if (context && !Native.isNull(context)) api.void.EVP_MD_CTX_free(context);
    api.void.EVP_PKEY_free(key);
  }
}
