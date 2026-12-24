let api;

function create(bits) {
  api ||= Native.library('/usr/lib/system/libcommonCrypto.dylib');
  // CommonDigest.h defines both contexts as 2 count, 8 hash and 16 work
  // words. SHA-256 uses 32-bit words and SHA-512 uses 64-bit words.
  const storage = new ArrayBuffer((2 + 8 + 16) * (bits === 256 ? 4 : 8));
  const prefix = 'CC_SHA' + bits;
  if (api[prefix + '_Init'](storage) !== 1) throw Error('Cannot initialize SHA-' + bits);
  return {storage, prefix};
}

function update({storage, prefix}, data, size) {
  return api[prefix + '_Update'](storage, data, size) === 1;
}

function finish({storage, prefix}, output) {
  return api[prefix + '_Final'](output, storage) === 1;
}

export const adapter = {create, update, finish};
