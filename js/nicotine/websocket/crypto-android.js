import { randomBytes } from '../../secure-random/random.js';
import { Java } from '../../jni/java.js';
import { base64 } from '../../base64.js';

// Installed Android JCA supplies private route tokens and RFC 6455 SHA-1.
export class AndroidCrypto {
  token() {
    return Array.from(randomBytes(32), value => value.toString(16).padStart(2,'0')).join('');
  }

  accept(key) {
    const type = Java.type('java/security/MessageDigest');
    const digest = type.staticMethod('getInstance','(Ljava/lang/String;)Ljava/security/MessageDigest;')('SHA-1');
    const text = key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
    const bytes = Java.array('[B',Array.from(text,character => character.charCodeAt(0)));
    let result;
    try {
      result = type.method('digest','([B)[B')(digest,bytes);
      return base64(Uint8Array.from(Java.elements('[B',result),value => value & 255).buffer);
    } finally { Java.release(bytes); Java.release(digest); if (result) Java.release(result); }
  }
}
