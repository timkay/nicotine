import { Java } from '../../jni/java.js';

export function sha256(buffer) {
  const type = Java.type('java/security/MessageDigest');
  const provider = type.staticMethod('getInstance', '(Ljava/lang/String;)Ljava/security/MessageDigest;')('SHA-256');
  const input = Java.array('[B', Array.from(new Uint8Array(buffer), byte => byte > 127 ? byte - 256 : byte));
  let result;
  try {
    result = type.method('digest', '([B)[B')(provider, input);
    return Array.from(Java.elements('[B', result), byte => (byte & 255).toString(16).padStart(2, '0')).join('');
  } finally {
    Java.release(input);
    Java.release(provider);
    if (result) Java.release(result);
  }
}
