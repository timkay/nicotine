import { base64, decodeBase64Quartets } from '../../base64.js';
import { randomBytes } from '../../secure-random/random.js';
// Serialization is JavaScript; all cryptography is provided by Apple Security.
export const security = Native.library('/System/Library/Frameworks/Security.framework/Security');
export const cf = Native.library('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
export const system = Native.library('/usr/lib/libSystem.B.dylib');
export const nil = value => Native.isNull(value);
export function check(status, operation) {
  if (status) throw Error('TLS ' + operation + ' failed (macOS ' + status + ')');
}
export function release(value) { if (value && !nil(value)) cf.void.CFRelease(value); }
system.ptr.dlopen('/System/Library/Frameworks/Security.framework/Security', 2);
export function constant(name) {
  const symbol = system.ptr.dlsym(-2n, name);
  if (nil(symbol)) throw Error('Missing Apple constant: ' + name);
  const slot = new BigUint64Array(1);
  system.void.memcpy(slot.buffer, symbol, 8n);
  return Native.pointer(slot[0]);
}
export function pointer(value, operation) {
  if (nil(value)) throw Error('TLS ' + operation + ' failed');
  return value;
}
export function data(bytes) { return pointer(cf.ptr.CFDataCreate(null, bytes.buffer, BigInt(bytes.length)), 'CFData'); }
export function copyData(value) {
  const size = Number(cf.i64.CFDataGetLength(value));
  if (size < 0 || size > 1048576) throw Error('Native data exceeds 1 MiB');
  const bytes = new Uint8Array(size);
  if (size) system.void.memcpy(bytes.buffer, cf.ptr.CFDataGetBytePtr(value), BigInt(size));
  return bytes;
}
export function string(value) { return pointer(cf.ptr.CFStringCreateWithCString(null, value, 0x08000100), 'CFString'); }
export function array(values) {
  const pointers = new BigUint64Array(values.map(value => Native.address(value)));
  // No callbacks: callers retain all elements throughout this array's lifetime.
  return pointer(cf.ptr.CFArrayCreate(null, pointers.buffer, BigInt(values.length), null), 'CFArray');
}
export function dictionary(entries) {
  const keys = new BigUint64Array(entries.map(([name]) => Native.address(constant(name))));
  const values = new BigUint64Array(entries.map(([, value]) => Native.address(value)));
  return pointer(cf.ptr.CFDictionaryCreate(null, keys.buffer, values.buffer, BigInt(entries.length), null, null), 'CFDictionary');
}
export function keyAttributes(generate = false) {
  const number = cf.ptr.CFNumberCreate(null, 3, new Int32Array([2048]).buffer);
  const attributes = dictionary([
    ['kSecAttrKeyType', constant('kSecAttrKeyTypeRSA')],
    ['kSecAttrKeyClass', constant('kSecAttrKeyClassPrivate')],
    ...(generate ? [['kSecAttrKeySizeInBits', number]] : []),
    ['kSecAttrIsPermanent', constant('kCFBooleanFalse')],
  ]);
  return {attributes, close() { release(attributes); release(number); }};
}
export function pem(label, bytes) {
  const encoded = base64(bytes);
  return '-----BEGIN ' + label + '-----\n' + encoded.match(/.{1,64}/g).join('\n') + '\n-----END ' + label + '-----\n';
}
export function parsePEM(value, label) {
  if (value instanceof Uint8Array) {
    if (value.length > 1048576) throw Error('PEM exceeds 1 MiB');
    let text = '';
    for (const byte of value) { if (byte > 127) throw Error('PEM must be ASCII'); text += String.fromCharCode(byte); }
    value = text;
  }
  if (typeof value !== 'string' || !value.length || value.length > 1048576) throw Error('Expected PEM, at most 1 MiB');
  const expression = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/g;
  const blocks = [];
  let match, consumed = 0;
  while ((match = expression.exec(value))) {
    if (value.slice(consumed, match.index).trim()) throw Error('Invalid PEM text');
    consumed = expression.lastIndex;
    if (label && match[1] !== label) throw Error('Expected ' + label);
    const encoded = match[2].replace(/\s/g, '');
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded) || !encoded.length) throw Error('Invalid base64');
    blocks.push({label: match[1], bytes: decodeBase64Quartets(encoded)});
  }
  if (!blocks.length || value.slice(consumed).trim()) throw Error('Invalid PEM');
  return blocks;
}
export function certificate(bytes) {
  const storage = data(bytes);
  try { return pointer(security.ptr.SecCertificateCreateWithData(null, storage), 'certificate import'); }
  finally { release(storage); }
}
export function join(...parts) {
  const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) { result.set(part, offset); offset += part.length; }
  return result;
}
export function der(tag, ...parts) {
  const content = join(...parts);
  let size = content.length, length = [];
  if (size < 128) length = [size];
  else { while (size) { length.unshift(size & 255); size >>>= 8; } length.unshift(128 | length.length); }
  return join(new Uint8Array([tag, ...length]), content);
}
export const sequence = (...parts) => der(0x30, ...parts);
export const ascii = text => Uint8Array.from(text, character => character.charCodeAt(0));
export function oid(text) {
  const values = text.split('.').map(Number), bytes = [values[0] * 40 + values[1]];
  for (const value of values.slice(2)) {
    let number = value, encoded = [number & 127];
    while ((number = Math.floor(number / 128))) encoded.unshift(128 | (number & 127));
    bytes.push(...encoded);
  }
  return der(6, new Uint8Array(bytes));
}
export function fields(bytes) {
  const result = [];
  let offset = 0;
  while (offset < bytes.length) {
    const start = offset, tag = bytes[offset++];
    let size = bytes[offset++];
    if (size & 128) {
      const count = size & 127;
      if (!count || count > 4 || offset + count > bytes.length) throw Error('Invalid DER length');
      size = 0;
      for (let i = 0; i < count; i++) size = size * 256 + bytes[offset++];
    }
    if (size === undefined || offset + size > bytes.length) throw Error('Truncated DER');
    result.push({tag, content: bytes.slice(offset, offset + size), raw: bytes.slice(start, offset + size)});
    offset += size;
  }
  return result;
}
const rsaEncryption = sequence(oid('1.2.840.113549.1.1.1'), der(5));
const rsaSHA256 = sequence(oid('1.2.840.113549.1.1.11'), der(5));
export function importKey(value) {
  const blocks = parsePEM(value);
  if (blocks.length !== 1) throw Error('Expected one private key');
  let {bytes, label} = blocks[0];
  if (label === 'PRIVATE KEY') {
    const outer = fields(bytes);
    const inner = outer.length === 1 && outer[0].tag === 0x30 ? fields(outer[0].content) : [];
    if (inner.length < 3 || inner[2].tag !== 4 || inner[1].raw.length !== rsaEncryption.length ||
        !inner[1].raw.every((byte, index) => byte === rsaEncryption[index])) throw Error('Only unencrypted RSA PKCS#8 or PKCS#1 keys are supported');
    bytes = inner[2].content;
  } else if (label !== 'RSA PRIVATE KEY') throw Error('Expected unencrypted RSA private key');
  const attrs = keyAttributes(), storage = data(bytes);
  try { return pointer(security.ptr.SecKeyCreateWithData(storage, attrs.attributes, null), 'RSA private key import'); }
  finally { release(storage); attrs.close(); bytes.fill(0); blocks[0].bytes.fill(0); }
}
export function createIdentity() {
  const owned = [], attrs = keyAttributes(true);
  const own = value => { owned.push(value); return value; };
  let privateBytes;
  try {
    const key = own(pointer(security.ptr.SecKeyCreateRandomKey(attrs.attributes, null), 'RSA2048 generation'));
    const publicKey = own(pointer(security.ptr.SecKeyCopyPublicKey(key), 'public key'));
    const publicData = own(pointer(security.ptr.SecKeyCopyExternalRepresentation(publicKey, null), 'public export'));
    const privateData = own(pointer(security.ptr.SecKeyCopyExternalRepresentation(key, null), 'private export'));
    privateBytes = copyData(privateData);
    const serial = randomBytes(16);
    serial[0] = (serial[0] & 127) | 1;
    const name = sequence(der(0x31, sequence(oid('2.5.4.3'), der(12, ascii('localhost')))));
    const now = new Date(), expires = new Date(now.getTime() + 365 * 86400000);
    const utc = date => der(0x17, ascii(date.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));
    const extension = (id, value, critical = false) => sequence(oid(id), ...(critical ? [der(1, new Uint8Array([255]))] : []), der(4, value));
    const extensions = der(0xa3, sequence(
      // A directly trusted self-signed leaf uses no KeyUsage extension. A KU
      // lacking keyCertSign prevents some native verifiers from recognizing
      // self-signing. CA:FALSE still prevents this leaf from issuing a chain.
      extension('2.5.29.19', sequence(), true),
      extension('2.5.29.37', sequence(oid('1.3.6.1.5.5.7.3.1'), oid('1.3.6.1.5.5.7.3.2'))),
      extension('2.5.29.17', sequence(der(0x82, ascii('localhost')), der(0x87, new Uint8Array([127, 0, 0, 1])), der(0x87, new Uint8Array([0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1])))),
    ));
    const tbs = sequence(der(0xa0, der(2, new Uint8Array([2]))), der(2, serial), rsaSHA256,
      name, sequence(utc(now), utc(expires)), name,
      sequence(rsaEncryption, der(3, new Uint8Array([0]), copyData(publicData))), extensions);
    const message = own(data(tbs));
    const signature = own(pointer(security.ptr.SecKeyCreateSignature(key, constant('kSecKeyAlgorithmRSASignatureMessagePKCS1v15SHA256'), message, null), 'certificate signature'));
    return {cert: pem('CERTIFICATE', sequence(tbs, rsaSHA256, der(3, new Uint8Array([0]), copyData(signature)))), key: pem('RSA PRIVATE KEY', privateBytes)};
  } finally {
    if (privateBytes) privateBytes.fill(0);
    for (const value of owned.reverse()) release(value);
    attrs.close();
  }
}
