import {security, constant, data, copyData, release, pointer, importKey, parsePEM, fields, dictionary} from '../../network/tls/apple.js';
function readKey(bytes) {
  const pem = parsePEM(new Uint8Array(bytes))[0];
  if (pem.label.includes('PRIVATE')) return importKey(new Uint8Array(bytes));
  let raw = pem.bytes;
  if (pem.label === 'PUBLIC KEY') {
    const parts = fields(fields(raw)[0].content);
    if (parts.length !== 2 || parts[1].tag !== 3 || parts[1].content[0] !== 0) throw Error('Invalid RSA public key');
    raw = parts[1].content.slice(1);
  } else if (pem.label !== 'RSA PUBLIC KEY') throw Error('Unsupported RSA PEM');
  const attrs = dictionary([['kSecAttrKeyType', constant('kSecAttrKeyTypeRSA')], ['kSecAttrKeyClass', constant('kSecAttrKeyClassPublic')]]);
  const storage = data(raw);
  try { return pointer(security.ptr.SecKeyCreateWithData(storage, attrs, null), 'RSA public import'); }
  finally { release(storage); release(attrs); }
}
export function signature(algorithm, bytes, keyBytes, signed) {
  const digest = String(algorithm).toLowerCase().replace(/^rsa-/, '').replace('-', '');
  const hashes = {sha1: 'SHA1', sha256: 'SHA256', sha384: 'SHA384', sha512: 'SHA512'};
  if (!hashes[digest]) throw Error('Unsupported RSA digest');
  let key = readKey(keyBytes), message, signatureData, publicKey;
  try {
    const mode = constant('kSecKeyAlgorithmRSASignatureMessagePKCS1v15' + hashes[digest]);
    message = data(new Uint8Array(bytes));
    if (signed !== undefined) {
      const label = parsePEM(new Uint8Array(keyBytes))[0].label;
      if (label.includes('PRIVATE')) { publicKey = pointer(security.ptr.SecKeyCopyPublicKey(key), 'RSA public key'); }
      signatureData = data(new Uint8Array(signed));
      return !!security.SecKeyVerifySignature(publicKey || key, mode, message, signatureData, null);
    }
    signatureData = pointer(security.ptr.SecKeyCreateSignature(key, mode, message, null), 'RSA signature');
    return copyData(signatureData);
  } finally { release(publicKey); release(signatureData); release(message); release(key); }
}
