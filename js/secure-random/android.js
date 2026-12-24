import {Java} from '../jni/java.js';

export function fill(bytes) {
  const type = Java.type('java/security/SecureRandom');
  const random = type.constructor('()V')();
  const buffer = Java.array('[B', new Array(bytes.length).fill(0));
  try {
    type.method('nextBytes','([B)V')(random,buffer);
    bytes.set(Java.elements('[B',buffer));
  } finally { Java.release(buffer); Java.release(random); }
}
