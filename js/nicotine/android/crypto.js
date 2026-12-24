import {Java} from '../../jni/java.js';
import {utf8} from '../text.js';

const bytes = value => Java.array('[B', Array.from(value, byte => byte > 127 ? byte - 256 : byte));
const result = value => {
  try { return Uint8Array.from(Java.elements('[B',value), byte => byte & 255); }
  finally { Java.release(value); }
};
const Cipher = Java.type('javax/crypto/Cipher');
const Key = Java.type('javax/crypto/spec/SecretKeySpec');
const IV = Java.type('javax/crypto/spec/IvParameterSpec');

// Android supplies the cryptographic primitives. Wire formats and negotiation
// remain in the readable JavaScript protocol modules.
export class Crypto {
  random(length) {
    const random = Java.type('java/security/SecureRandom').constructor('()V')();
    const buffer = bytes(new Uint8Array(length));
    try {
      Java.type('java/security/SecureRandom').method('nextBytes','([B)V')(random, buffer);
      return Uint8Array.from(Java.elements('[B',buffer), byte => byte & 255);
    } finally { Java.release(buffer); Java.release(random); }
  }
  hash(name, ...parts) {
    const type = Java.type('java/security/MessageDigest');
    const digest = type.staticMethod('getInstance','(Ljava/lang/String;)Ljava/security/MessageDigest;')(name);
    try {
      for (const part of parts) {
        const input = bytes(part);
        try { type.method('update','([B)V')(digest,input); } finally { Java.release(input); }
      }
      return result(type.method('digest','()[B')(digest));
    } finally { Java.release(digest); }
  }
  cipher(transformation, mode, key, iv, input) {
    const cipher = Cipher.staticMethod('getInstance','(Ljava/lang/String;)Ljavax/crypto/Cipher;')(transformation);
    const raw = bytes(key), vector = bytes(iv), data = bytes(input);
    let secret, parameters;
    try {
      secret = Key.constructor('([BLjava/lang/String;)V')(raw,'AES');
      parameters = IV.constructor('([B)V')(vector);
      Cipher.method('init','(ILjava/security/Key;Ljava/security/spec/AlgorithmParameterSpec;)V')(cipher,mode,secret,parameters);
      return result(Cipher.method('doFinal','([B)[B')(cipher,data));
    } finally {
      for (const value of [parameters,secret,data,vector,raw,cipher]) if (value) Java.release(value);
    }
  }
  aesCbcEncrypt(key,iv,input) { return this.cipher('AES/CBC/NoPadding',1,key,iv,input); }
  aesCbcDecrypt(key,iv,input) { return this.cipher('AES/CBC/NoPadding',2,key,iv,input); }
  aesCtr(key,iv,input) { return this.cipher('AES/CTR/NoPadding',1,key,iv,input); }
  hmac(name,key,input) {
    const type = Java.type('javax/crypto/Mac');
    const mac = type.staticMethod('getInstance','(Ljava/lang/String;)Ljavax/crypto/Mac;')(name);
    const raw = bytes(key), data = bytes(input);
    let secret;
    try {
      secret = Key.constructor('([BLjava/lang/String;)V')(raw,name);
      type.method('init','(Ljava/security/Key;)V')(mac,secret);
      return result(type.method('doFinal','([B)[B')(mac,data));
    } finally { for (const value of [secret,data,raw,mac]) if (value) Java.release(value); }
  }
  hmacSha1(key,input) { return this.hmac('HmacSHA1',key,input); }
  pbkdf2(password,salt,iterations,length,hash) {
    const raw = bytes(password), saltBytes = bytes(salt);
    const decoded = utf8(password);
    const chars = Java.array('[C', Array.from({length:decoded.length}, (_,index) => decoded.charCodeAt(index)));
    const Spec = Java.type('javax/crypto/spec/PBEKeySpec');
    const Factory = Java.type('javax/crypto/SecretKeyFactory');
    let spec, factory, key;
    try {
      spec = Spec.constructor('([C[BII)V')(chars,saltBytes,iterations,length * 8);
      factory = Factory.staticMethod('getInstance','(Ljava/lang/String;)Ljavax/crypto/SecretKeyFactory;')('PBKDF2WithHmac' + hash.replaceAll('-',''));
      key = Factory.method('generateSecret','(Ljava/security/spec/KeySpec;)Ljavax/crypto/SecretKey;')(factory,spec);
      return result(Java.type('javax/crypto/SecretKey').method('getEncoded','()[B')(key));
    } finally {
      if (spec) Spec.method('clearPassword','()V')(spec);
      for (const value of [key,factory,spec,chars,saltBytes,raw]) if (value) Java.release(value);
    }
  }

  createRsaIdentity() {
    const type = Java.type('java/security/KeyPairGenerator');
    const generator = type.staticMethod('getInstance','(Ljava/lang/String;)Ljava/security/KeyPairGenerator;')('RSA');
    let pair, publicKey, privateKey;
    try {
      type.method('initialize','(I)V')(generator,2048);
      pair = type.method('generateKeyPair','()Ljava/security/KeyPair;')(generator);
      const Pair = Java.type('java/security/KeyPair');
      publicKey = Pair.method('getPublic','()Ljava/security/PublicKey;')(pair);
      privateKey = Pair.method('getPrivate','()Ljava/security/PrivateKey;')(pair);
      const encoded = result(Java.type('java/security/Key').method('getEncoded','()[B')(publicKey));
      let closed = false;
      return {publicKey:encoded, decrypt(input) {
        const cipher = Cipher.staticMethod('getInstance','(Ljava/lang/String;)Ljavax/crypto/Cipher;')('RSA/ECB/PKCS1Padding');
        const data = bytes(input);
        try {
          Cipher.method('init','(ILjava/security/Key;)V')(cipher,2,privateKey);
          return result(Cipher.method('doFinal','([B)[B')(cipher,data));
        } finally { Java.release(data); Java.release(cipher); }
      }, close() { if (!closed) { closed = true; Java.release(privateKey); } }};
    } catch (error) { if (privateKey) Java.release(privateKey); throw error; }
    finally { for (const value of [publicKey,pair,generator]) if (value) Java.release(value); }
  }
}
