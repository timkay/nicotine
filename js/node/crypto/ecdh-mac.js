import {security, cf, constant, dictionary, data, copyData, release, pointer} from '../../network/tls/apple.js';
const bits = {prime256v1: 256, secp384r1: 384, secp521r1: 521};
function attributes(curve, privateKey) {
  const number = cf.ptr.CFNumberCreate(null, 3, new Int32Array([bits[curve]]).buffer);
  const attrs = dictionary([['kSecAttrKeyType', constant('kSecAttrKeyTypeECSECPrimeRandom')],
    ['kSecAttrKeyClass', constant(privateKey ? 'kSecAttrKeyClassPrivate' : 'kSecAttrKeyClassPublic')],
    ['kSecAttrKeySizeInBits', number]]);
  return {attrs, close() { release(attrs); release(number); }};
}
function importKey(curve, bytes, privateKey) {
  const attrs = attributes(curve, privateKey), storage = data(new Uint8Array(bytes));
  try { return pointer(security.ptr.SecKeyCreateWithData(storage, attrs.attrs, null), 'EC import'); }
  finally { release(storage); attrs.close(); }
}
export function privateKey(curve) {
  const attrs = attributes(curve, true); let key, exported;
  try {
    key = pointer(security.ptr.SecKeyCreateRandomKey(attrs.attrs, null), 'EC generation');
    exported = pointer(security.ptr.SecKeyCopyExternalRepresentation(key, null), 'EC export');
    return copyData(exported).buffer;
  } finally { release(exported); release(key); attrs.close(); }
}
export function privateScalar(curve, blob) { return new Uint8Array(blob).slice(1 + 2 * Math.ceil(bits[curve] / 8)); }
export function publicKey(curve, blob, format) {
  const size = Math.ceil(bits[curve] / 8), point = new Uint8Array(blob).slice(0, 1 + size * 2);
  const parity = point[point.length - 1] & 1;
  if (format === 2) { const result = point.slice(0, 1 + size); result[0] = 2 + parity; return result; }
  if (format === 6) point[0] = 6 + parity;
  return point;
}
export function sharedSecret(curve, blob, peer) {
  const point = new Uint8Array(peer);
  if (point[0] !== 4 || point.length !== 1 + 2 * Math.ceil(bits[curve] / 8)) throw Error('macOS ECDH requires an uncompressed peer point');
  let key, remote, result; const params = dictionary([]);
  try {
    key = importKey(curve, blob, true); remote = importKey(curve, peer, false);
    result = pointer(security.ptr.SecKeyCopyKeyExchangeResult(key, constant('kSecKeyAlgorithmECDHKeyExchangeStandard'), remote, params, null), 'ECDH agreement');
    return copyData(result);
  } finally { release(result); release(remote); release(key); release(params); }
}
