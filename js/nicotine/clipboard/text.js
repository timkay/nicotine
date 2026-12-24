import {encodeText} from '../encode-text.js';

// Leave room for the remote protocol header within its one-MiB message limit.
export const TEXT_LIMIT = 1024 * 1024 - 64;

export function clipboardBytes(text) {
  if (typeof text !== 'string' || text.includes('\0')) throw Error('Clipboard requires plain text without NUL characters');
  if (text.length > TEXT_LIMIT) throw Error('Clipboard text exceeds one MiB');
  const bytes = encodeText(text);
  if (bytes.byteLength > TEXT_LIMIT) throw Error('Clipboard text exceeds one MiB');
  return bytes;
}

export class ClipboardState {
  result(text, force) {
    const changed = text !== this.lastText;
    this.lastText = text;
    return force || changed ? text : null;
  }
  close() { this.closed = true; }
}
