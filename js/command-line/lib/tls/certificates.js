import { File } from '../../../nicotine/file.js';
import { utf8 } from '../../../nicotine/text.js';
import { decodeBase64 } from '../../../base64-decode.js';

export function certificates(path) {
  const text = utf8(File.open(path).bytes(4 * 1024 * 1024));
  const result = [...text.matchAll(/-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/g)]
    .map(match => decodeBase64(match[1]));
  if (!result.length || result.some(bytes => !bytes.length)) throw Error('CA file contains no PEM certificates');
  return result;
}
