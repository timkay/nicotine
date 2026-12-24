// The signed Linux engine already links OpenSSL 3.
let api;
const methods = {};

function create(bits) {
  api ||= Native.library('libcrypto.so.3');
  const method = methods[bits] ||= bits === 256 ? api.ptr.EVP_sha256() : api.ptr.EVP_sha512();
  const context = api.ptr.EVP_MD_CTX_new();
  if (Native.isNull(context)) throw Error('Cannot allocate SHA-' + bits + ' context');
  if (api.EVP_DigestInit_ex(context, method, null) !== 1) {
    release(context);
    throw Error('Cannot initialize SHA-' + bits);
  }
  return context;
}

function update(context, data, size) {
  return api.EVP_DigestUpdate(context, data, BigInt(size)) === 1;
}

function finish(context, output) {
  return api.EVP_DigestFinal_ex(context, output, null) === 1;
}

function release(context) { api.void.EVP_MD_CTX_free(context); }

export const adapter = {create, update, finish, release};
