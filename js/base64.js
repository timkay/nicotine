import { latin1 } from './latin1.js';

export const base64Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function base64(input, alphabet = 'base64') {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const encode = Uint8Array.prototype.toBase64;
  const url = alphabet === 'base64url';
  if (encode) return encode.call(bytes, url ? {alphabet, omitPadding: true} : undefined);
  const text = btoa(latin1(bytes));
  return url ? text.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : text;
}

export function decodeBase64Quartets(text) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(text);
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
