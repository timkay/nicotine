import {wide} from '../../nicotine/text.js';
import {Buffer} from '../buffer.js';

let library;
function check(status) { if (status < 0) throw Error('CNG signature operation failed: 0x' + (status >>> 0).toString(16)); }

// Only decoding and repacking ASN.1 happens in JavaScript. CNG performs key
// validation, hashing, RSA padding and all private/public-key arithmetic.
function elements(bytes) {
  const values = [];
  for (let offset = 0; offset < bytes.length;) {
    const tag = bytes[offset++];
    let length = bytes[offset++];
    if (length === undefined) throw Error('Truncated DER');
    if (length & 128) {
      const count = length & 127;
      if (!count || count > 4 || offset + count > bytes.length) throw Error('Invalid DER length');
      length = 0;
      for (let i = 0; i < count; i++) length = length * 256 + bytes[offset++];
    }
    if (offset + length > bytes.length) throw Error('Truncated DER value');
    values.push({tag, bytes: bytes.slice(offset, offset + length)});
    offset += length;
  }
  return values;
}
function sequence(bytes) {
  const values = elements(bytes);
  if (values.length !== 1 || values[0].tag !== 48) throw Error('Expected DER sequence');
  return elements(values[0].bytes);
}
function integer(value) {
  if (!value || value.tag !== 2 || !value.bytes.length || (value.bytes[0] & 128)) throw Error('Invalid RSA integer');
  let offset = 0;
  while (offset < value.bytes.length - 1 && value.bytes[offset] === 0) offset++;
  return value.bytes.slice(offset);
}
function rsaAlgorithm(value) {
  if (!value || value.tag !== 48) throw Error('Expected RSA algorithm identifier');
  const oid = elements(value.bytes)[0];
  if (!oid || oid.tag !== 6 || Buffer.from(oid.bytes).toString('hex') !== '2a864886f70d010101')
    throw Error('Only RSA PEM keys are supported on Windows');
}
function keyBlob(pem, signing) {
  const text = Buffer.from(pem).toString('utf8');
  const match = /-----BEGIN (RSA PRIVATE KEY|RSA PUBLIC KEY|PRIVATE KEY|PUBLIC KEY)-----([\s\S]*?)-----END \1-----/.exec(text);
  if (!match) throw Error('Expected unencrypted RSA PEM key');
  let values = sequence(Buffer.from(match[2].replace(/\s/g, ''), 'base64'));
  let privateKey = match[1].includes('PRIVATE');
  if (match[1] === 'PRIVATE KEY') {
    rsaAlgorithm(values[1]);
    if (values[2]?.tag !== 4) throw Error('Invalid PKCS8 key');
    values = sequence(values[2].bytes);
  } else if (match[1] === 'PUBLIC KEY') {
    rsaAlgorithm(values[0]);
    if (values[1]?.tag !== 3 || values[1].bytes[0] !== 0) throw Error('Invalid SPKI key');
    values = sequence(values[1].bytes.slice(1));
  }
  if (signing && !privateKey) throw Error('Signing requires a private key');
  if (privateKey && (values.length !== 9 || integer(values[0])[0] !== 0)) throw Error('Unsupported RSA private key');
  if (!privateKey && values.length !== 2) throw Error('Invalid RSA public key');
  const modulus = integer(values[privateKey ? 1 : 0]);
  const exponent = integer(values[privateKey ? 2 : 1]);
  const prime1 = signing ? integer(values[4]) : new Uint8Array();
  const prime2 = signing ? integer(values[5]) : new Uint8Array();
  const blob = new ArrayBuffer(24 + exponent.length + modulus.length + prime1.length + prime2.length);
  new Uint32Array(blob, 0, 6).set([signing ? 0x32415352 : 0x31415352,
    modulus.length * 8, exponent.length, modulus.length, prime1.length, prime2.length]);
  let offset = 24;
  for (const part of [exponent, modulus, prime1, prime2]) {
    new Uint8Array(blob, offset, part.length).set(part);
    offset += part.length;
  }
  return blob;
}
export function signature(algorithm, bytes, pem, signed) {
  const digestName = typeof algorithm === 'string' ? algorithm.toUpperCase().replace(/^RSA-/, '').replace(/-/g, '') : '';
  const lengths = {SHA1: 20, SHA256: 32, SHA384: 48, SHA512: 64};
  if (!lengths[digestName]) throw Error('Unsupported Windows RSA signature digest');
  const api = library ||= Native.library('bcrypt.dll');
  const rsa = new BigUint64Array(1), hashProvider = new BigUint64Array(1), key = new BigUint64Array(1);
  const signing = signed === undefined;
  const blob = keyBlob(pem, signing);
  try {
    check(api.BCryptOpenAlgorithmProvider(rsa.buffer, wide('RSA'), null, 0));
    check(api.BCryptImportKeyPair(rsa[0], 0n, wide(signing ? 'RSAPRIVATEBLOB' : 'RSAPUBLICBLOB'), key.buffer, blob, blob.byteLength, 0));
    check(api.BCryptOpenAlgorithmProvider(hashProvider.buffer, wide(digestName), null, 0));
    const digest = new ArrayBuffer(lengths[digestName]);
    check(api.BCryptHash(hashProvider[0], null, 0, bytes, bytes.byteLength, digest, digest.byteLength));
    const digestLabel = wide(digestName);
    const padding = new BigUint64Array([Native.address(digestLabel)]);
    if (!signing) {
      const status = api.BCryptVerifySignature(key[0], padding.buffer, digest, digest.byteLength, signed, signed.byteLength, 2);
      if ((status >>> 0) === 0xc000a000) return false; // STATUS_INVALID_SIGNATURE
      check(status);
      return true;
    }
    const length = new Uint32Array(1);
    check(api.BCryptSignHash(key[0], padding.buffer, digest, digest.byteLength, null, 0, length.buffer, 2));
    const output = new ArrayBuffer(length[0]);
    check(api.BCryptSignHash(key[0], padding.buffer, digest, digest.byteLength, output, output.byteLength, length.buffer, 2));
    return new Uint8Array(output, 0, length[0]);
  } finally {
    if (key[0]) api.BCryptDestroyKey(key[0]);
    if (hashProvider[0]) api.BCryptCloseAlgorithmProvider(hashProvider[0], 0);
    if (rsa[0]) api.BCryptCloseAlgorithmProvider(rsa[0], 0);
  }
}
