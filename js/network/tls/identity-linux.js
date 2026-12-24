import { textOf } from '../../bytes.js';

// An ephemeral, native-generated identity. Pairing authenticates its public
// certificate; it is never installed in a user or system trust store.
export function createIdentity() {
  const api = Native.library('libcrypto.so.3');
  const context = api.ptr.EVP_PKEY_CTX_new_id(6, null); // RSA
  let key = null, cert = null;
  const check = value => { if (value <= 0) throw Error('Cannot generate TLS identity'); };
  function writePEM(write) {
    const bio = api.ptr.BIO_new(api.ptr.BIO_s_mem());
    if (Native.isNull(bio)) throw Error('Cannot allocate identity buffer');
    try {
      check(write(bio));
      const size = Number(api.i64.BIO_ctrl(bio, 10, 0n, null));
      const bytes = new Uint8Array(size);
      if (api.BIO_read(bio, bytes.buffer, size) !== size) throw Error('Cannot read TLS identity');
      return textOf(bytes);
    } finally { api.BIO_free(bio); }
  }
  try {
    if (Native.isNull(context)) throw Error('Cannot allocate native key generator');
    check(api.EVP_PKEY_keygen_init(context));
    check(api.EVP_PKEY_CTX_set_rsa_keygen_bits(context, 2048));
    const pointer = new BigUint64Array(1);
    check(api.EVP_PKEY_keygen(context, pointer.buffer)); key = Native.pointer(pointer[0]);
    cert = api.ptr.X509_new();
    if (Native.isNull(cert)) throw Error('Cannot create TLS certificate');
    check(api.X509_set_version(cert, 2n));
    const serial = new BigUint64Array(1);
    check(api.RAND_bytes(serial.buffer, 8));
    check(api.ASN1_INTEGER_set(api.ptr.X509_get_serialNumber(cert), (serial[0] & 0x7fffffffffffffffn) || 1n));
    api.ptr.X509_gmtime_adj(api.ptr.X509_getm_notBefore(cert), -300n);
    api.ptr.X509_gmtime_adj(api.ptr.X509_getm_notAfter(cert), 31536000n);
    check(api.X509_set_pubkey(cert, key));
    const name = api.ptr.X509_get_subject_name(cert);
    check(api.X509_NAME_add_entry_by_txt(name, 'CN', 0x1001, 'localhost', -1, -1, 0));
    check(api.X509_set_issuer_name(cert, name));
    for (const [nid, value] of [[85, 'DNS:localhost'], [87, 'critical,CA:FALSE'], [83, 'critical,digitalSignature,keyEncipherment'], [126, 'serverAuth']]) {
      const extension = api.ptr.X509V3_EXT_conf_nid(null, null, nid, value);
      if (Native.isNull(extension)) throw Error('Cannot create TLS certificate extension');
      try { check(api.X509_add_ext(cert, extension, -1)); }
      finally { api.void.X509_EXTENSION_free(extension); }
    }
    check(api.X509_sign(cert, key, api.ptr.EVP_sha256()));
    return {
      cert: writePEM(bio => api.PEM_write_bio_X509(bio, cert)),
      key: writePEM(bio => api.PEM_write_bio_PrivateKey(bio, key, null, null, 0, undefined, null)),
    };
  } finally {
    if (!Native.isNull(cert)) api.void.X509_free(cert);
    if (!Native.isNull(key)) api.void.EVP_PKEY_free(key);
    if (!Native.isNull(context)) api.void.EVP_PKEY_CTX_free(context);
  }
}
