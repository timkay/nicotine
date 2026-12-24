import {Java} from '../../../jni/java.js';

export function hmac(name, secret, counter) {
  const algorithm = {SHA1:'HmacSHA1', SHA256:'HmacSHA256', SHA512:'HmacSHA512'}[name];
  if (!algorithm) throw Error('Unsupported code algorithm');
  const counterBytes = Array(8).fill(0);
  let value = BigInt(counter);
  for (let index = 7; index >= 0; index--) {
    counterBytes[index] = Number(value & 255n);
    value >>= 8n;
  }
  const references = [];
  const sensitive = [];
  const hold = reference => { references.push(reference); return reference; };
  try {
    const keyBytes = hold(Java.array('[B', secret)); sensitive.push(keyBytes);
    const message = hold(Java.array('[B', counterBytes)); sensitive.push(message);
    const key = hold(Java.type('javax/crypto/spec/SecretKeySpec').constructor('([BLjava/lang/String;)V')(keyBytes, algorithm));
    const macType = Java.type('javax/crypto/Mac');
    const mac = hold(macType.staticMethod('getInstance','(Ljava/lang/String;)Ljavax/crypto/Mac;')(algorithm));
    macType.method('init','(Ljava/security/Key;)V')(mac, key);
    const digest = hold(macType.method('doFinal','([B)[B')(mac, message)); sensitive.push(digest);
    return Java.elements('[B', digest).map(byte => (byte & 255).toString(16).padStart(2, '0')).join('');
  } finally {
    secret.fill(0); counterBytes.fill(0);
    const arrays = Java.type('java/util/Arrays');
    for (const bytes of sensitive) arrays.staticMethod('fill','([BB)V')(bytes, 0);
    for (const reference of references.reverse()) Java.release(reference);
  }
}
