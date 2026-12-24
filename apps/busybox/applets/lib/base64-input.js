import { decodeBase64 } from '../../../../js/base64-decode.js';
import { decodeUTF8Chunks } from '../../../../js/utf8-chunks.js';

// Callers can collect the decoded bytes before publishing any output: a later
// read may contain invalid text or more data after a padded final quartet.
export function decodeBase64Chunks(chunks) {
  return decodeBase64TextChunks(decodeUTF8Chunks(chunks));
}

export function* decodeBase64TextChunks(chunks) {
  let pending = '', padded = false;
  for (const text of chunks) {
    const input = pending + text.replace(/\s+/g, '');
    if (!input.length) continue;
    if (padded) throw Error('Invalid base64 input');
    const end = input.length - input.length % 4;
    pending = input.slice(end);
    if (end) {
      const block = input.slice(0, end);
      padded = block.endsWith('=');
      if (padded && pending) throw Error('Invalid base64 input');
      yield decodeBase64(block).buffer;
    }
  }
  if (pending) throw Error('Invalid base64 input');
}
