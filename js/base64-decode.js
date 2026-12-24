import { decodeBase64Quartets } from './base64.js';
export { decodeBase64Quartets };

// A complete, padded input is accepted by the CLI, Buffer and the older
// byte helper. QuickJS can validate and decode it in a single native pass.
export function tryPaddedBase64(value) {
  if (typeof value === 'string' && Uint8Array.fromBase64) {
    try { return Uint8Array.fromBase64(value, {lastChunkHandling: 'strict'}); }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  }
  // The existing readers also accept Unicode whitespace and unused nonzero
  // bits in the final quartet. Preserve those cases on every engine.
  const text = value.replace(/\s+/g, '');
  if (text.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return undefined;
  return decodeBase64Quartets(text);
}

export function decodeBase64(value) {
  const bytes = tryPaddedBase64(value);
  if (!bytes) throw Error('Invalid base64 input');
  return bytes;
}
