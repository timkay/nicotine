// Native PEM decoding only; no JavaScript cryptography.
import { wide } from '../../nicotine/text.js';
export function bytesOf(text) {
  return Uint8Array.from([...text].map(c => c.charCodeAt(0)));
}
export function pem(value, label) {
  if (value instanceof Uint8Array) {
    if (value.length > 1048576) throw Error('PEM exceeds 1 MiB');
    value = Array.from(value, n => String.fromCharCode(n)).join('');
  }
  if (typeof value !== 'string' || value.length > 1048576 || value.includes('\0')) throw Error('Invalid PEM');
  const pattern = new RegExp('-----BEGIN ' + label + '-----([\\s\\S]*?)-----END ' + label + '-----', 'g');
  const matches = [...value.matchAll(pattern)];
  if (!matches.length || value.replace(pattern, '').trim()) throw Error('Expected ' + label + ' PEM only');
  return matches.map(match => {
    const input = wide(match[0]), size = new Uint32Array(1);
    const api = Native.library('crypt32.dll');
    if (!api.CryptStringToBinaryW(input, 0, 0, null, size.buffer, null, null)) throw Error('Invalid PEM encoding');
    const bytes = new Uint8Array(size[0]);
    if (!api.CryptStringToBinaryW(input, 0, 0, bytes.buffer, size.buffer, null, null)) throw Error('Invalid PEM encoding');
    return bytes;
  });
}
export function certificates(values) {
  return (Array.isArray(values) ? values : [values]).flatMap(value => pem(value, 'CERTIFICATE'));
}
