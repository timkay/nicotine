import {wide} from '../../nicotine/text.js';
// CNG owns all elliptic-curve arithmetic. Keep the complete exported private
// blob: importing a scalar alone would require deriving public coordinates.
const settings = {
  prime256v1: {algorithm: 'ECDH_P256', bits: 256, size: 32, publicMagic: 0x314b4345},
  secp384r1: {algorithm: 'ECDH_P384', bits: 384, size: 48, publicMagic: 0x334b4345},
  secp521r1: {algorithm: 'ECDH_P521', bits: 521, size: 66, publicMagic: 0x354b4345},
};
let library;
function check(status) { if (status < 0) throw Error('CNG ECDH failed: 0x' + (status >>> 0).toString(16)); }
function withProvider(curve, action) {
  const api = library ||= Native.library('bcrypt.dll');
  const provider = new BigUint64Array(1);
  check(api.BCryptOpenAlgorithmProvider(provider.buffer, wide(settings[curve].algorithm), null, 0));
  try { return action(api, provider[0], settings[curve]); }
  finally { api.BCryptCloseAlgorithmProvider(provider[0], 0); }
}
function exportBlob(api, key, type) {
  const length = new Uint32Array(1);
  check(api.BCryptExportKey(key, 0n, wide(type), null, 0, length.buffer, 0));
  const blob = new ArrayBuffer(length[0]);
  check(api.BCryptExportKey(key, 0n, wide(type), blob, blob.byteLength, length.buffer, 0));
  return blob;
}
export function privateKey(curve) {
  return withProvider(curve, (api, provider, config) => {
    const key = new BigUint64Array(1);
    check(api.BCryptGenerateKeyPair(provider, key.buffer, config.bits, 0));
    try {
      check(api.BCryptFinalizeKeyPair(key[0], 0));
      return exportBlob(api, key[0], 'ECCPRIVATEBLOB');
    } finally { api.BCryptDestroyKey(key[0]); }
  });
}
export function privateScalar(curve, blob) {
  return new Uint8Array(blob).slice(8 + 2 * settings[curve].size);
}
export function publicKey(curve, blob, format) {
  const size = settings[curve].size;
  const coordinates = new Uint8Array(blob, 8, 2 * size);
  const parity = coordinates[coordinates.length - 1] & 1;
  const output = new Uint8Array(1 + (format === 2 ? size : 2 * size));
  output[0] = format === 2 ? 2 + parity : format === 6 ? 6 + parity : 4;
  output.set(coordinates.subarray(0, output.length - 1), 1);
  return output;
}
export function sharedSecret(curve, blob, peer) {
  return withProvider(curve, (api, provider, config) => {
    const point = new Uint8Array(peer);
    if (point.length !== 1 + 2 * config.size || point[0] !== 4)
      throw Error('Windows ECDH requires an uncompressed peer point');
    const publicBlob = new ArrayBuffer(8 + 2 * config.size);
    new Uint32Array(publicBlob, 0, 2).set([config.publicMagic, config.size]);
    new Uint8Array(publicBlob, 8).set(point.subarray(1));
    const key = new BigUint64Array(1), remote = new BigUint64Array(1), agreement = new BigUint64Array(1);
    try {
      check(api.BCryptImportKeyPair(provider, 0n, wide('ECCPRIVATEBLOB'), key.buffer, blob, blob.byteLength, 0));
      check(api.BCryptImportKeyPair(provider, 0n, wide('ECCPUBLICBLOB'), remote.buffer, publicBlob, publicBlob.byteLength, 0));
      check(api.BCryptSecretAgreement(key[0], remote[0], agreement.buffer, 0));
      const output = new ArrayBuffer(config.size), length = new Uint32Array(1);
      check(api.BCryptDeriveKey(agreement[0], wide('TRUNCATE'), null, output, output.byteLength, length.buffer, 0));
      if (length[0] !== config.size) throw Error('Unexpected ECDH secret length');
      // CNG raw secrets are little-endian; Node and SSH use big-endian.
      return new Uint8Array(output).reverse();
    } finally {
      if (agreement[0]) api.BCryptDestroySecret(agreement[0]);
      if (remote[0]) api.BCryptDestroyKey(remote[0]);
      if (key[0]) api.BCryptDestroyKey(key[0]);
    }
  });
}
