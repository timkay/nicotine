import {Java} from '../../../jni/java.js';

const ITERATIONS = 600000;
const HEADER_SIZE = 40;
const MAX_PLAINTEXT = 1024 * 1024;

// The worker calls the platform's JCA provider; no cryptographic primitive is
// implemented in JavaScript. Byte arrays crossing JNI are cleared afterward.
export default function passwordCipher({marker, mode, password, bytes}) {
  if (typeof marker !== 'string' || !/^[ -~]{8}$/.test(marker)) throw Error('Invalid file marker');
  const magic = Array.from(marker, value => value.charCodeAt(0));
  if (typeof password !== 'string' || !password.length || password.length > 1024)
    throw Error('Enter a backup password (up to 1,024 characters).');
  if (!Array.isArray(bytes) || bytes.some(value => !Number.isInteger(value) || value < 0 || value > 255))
    throw Error('Invalid backup bytes.');
  if (mode === 'encrypt' && (password.length < 12 || !bytes.length || bytes.length > MAX_PLAINTEXT))
    throw Error('Use a password of at least 12 characters and a valid backup.');
  if (mode === 'decrypt' && (bytes.length < HEADER_SIZE + 17 || bytes.length > HEADER_SIZE + MAX_PLAINTEXT + 16 ||
      magic.some((value, index) => bytes[index] !== value) ||
      bytes[8] !== 0 || bytes[9] !== 9 || bytes[10] !== 39 || bytes[11] !== 192))
    throw Error('This is not a supported encrypted backup.');
  if (mode !== 'encrypt' && mode !== 'decrypt') throw Error('Invalid backup operation.');

  const references = [];
  const sensitive = [];
  const hold = value => { references.push(value); return value; };
  const array = (type, values) => { const result = hold(Java.array(type, values)); sensitive.push([type, result]); return result; };
  const type = name => Java.type(name);
  let spec;
  try {
    const chars = array('[C', password.split('').map(character => character.charCodeAt(0)));
    let salt, iv, header;
    if (mode === 'encrypt') {
      salt = array('[B', Array(16).fill(0));
      iv = array('[B', Array(12).fill(0));
      const randomType = type('java/security/SecureRandom');
      const random = hold(randomType.constructor('()V')());
      randomType.method('nextBytes', '([B)V')(random, salt);
      randomType.method('nextBytes', '([B)V')(random, iv);
      header = [...magic, 0, 9, 39, 192, ...Java.elements('[B', salt).map(value => value & 255),
        ...Java.elements('[B', iv).map(value => value & 255)];
    } else {
      header = bytes.slice(0, HEADER_SIZE);
      salt = array('[B', header.slice(12, 28));
      iv = array('[B', header.slice(28, 40));
    }
    const specType = type('javax/crypto/spec/PBEKeySpec');
    spec = hold(specType.constructor('([C[BII)V')(chars, salt, ITERATIONS, 256));
    const factoryType = type('javax/crypto/SecretKeyFactory');
    const factory = hold(factoryType.staticMethod('getInstance', '(Ljava/lang/String;)Ljavax/crypto/SecretKeyFactory;')('PBKDF2WithHmacSHA256'));
    const derived = hold(factoryType.method('generateSecret', '(Ljava/security/spec/KeySpec;)Ljavax/crypto/SecretKey;')(factory, spec));
    const keyBytes = hold(type('java/security/Key').method('getEncoded', '()[B')(derived));
    sensitive.push(['[B', keyBytes]);
    const key = hold(type('javax/crypto/spec/SecretKeySpec').constructor('([BLjava/lang/String;)V')(keyBytes, 'AES'));
    const parameters = hold(type('javax/crypto/spec/GCMParameterSpec').constructor('(I[B)V')(128, iv));
    const cipherType = type('javax/crypto/Cipher');
    const cipher = hold(cipherType.staticMethod('getInstance', '(Ljava/lang/String;)Ljavax/crypto/Cipher;')('AES/GCM/NoPadding'));
    cipherType.method('init', '(ILjava/security/Key;Ljava/security/spec/AlgorithmParameterSpec;)V')
      (cipher, mode === 'encrypt' ? 1 : 2, key, parameters);
    cipherType.method('updateAAD', '([B)V')(cipher, array('[B', header));
    const result = hold(cipherType.method('doFinal', '([B)[B')(cipher, array('[B', mode === 'encrypt' ? bytes : bytes.slice(HEADER_SIZE))));
    sensitive.push(['[B', result]);
    const output = Java.elements('[B', result).map(value => value & 255);
    return mode === 'encrypt' ? [...header, ...output] : output;
  } finally {
    if (spec) type('javax/crypto/spec/PBEKeySpec').method('clearPassword', '()V')(spec);
    const arrays = type('java/util/Arrays');
    for (const [signature, value] of sensitive) {
      const element = signature === '[C' ? 'C' : 'B';
      arrays.staticMethod('fill', `(${signature}${element})V`)(value, 0);
    }
    for (const value of references.reverse()) Java.release(value);
  }
}
