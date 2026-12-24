import { encodeUTF8, decodeUTF8, decodeStrictUTF8 } from '../utf8.js';
import { utf8Tail } from '../utf8-chunks.js';
import { decoderInput } from './decoder-input.js';

const windows1252 = [0x20ac,0x81,0x201a,0x192,0x201e,0x2026,0x2020,0x2021,0x2c6,0x2030,0x160,0x2039,0x152,0x8d,0x17d,0x8f,
  0x90,0x2018,0x2019,0x201c,0x201d,0x2022,0x2013,0x2014,0x2dc,0x2122,0x161,0x203a,0x153,0x9d,0x17e,0x178];

// StringDecoder can defer malformed sequences. TextDecoder must report them
// in this call, so only retain a suffix that can still form a Unicode scalar.
function completeUTF8Length(bytes) {
  const start = bytes.length - utf8Tail(bytes);
  if (start === bytes.length) return start;
  const lead = bytes[start], second = bytes[start + 1];
  if (lead < 0xc2 || lead > 0xf4 || lead === 0xe0 && second < 0xa0 ||
      lead === 0xed && second > 0x9f || lead === 0xf0 && second < 0x90 ||
      lead === 0xf4 && second > 0x8f) return bytes.length;
  return start;
}

export class TextEncoder {
  get encoding() { return 'utf-8'; }
  encode(value = '') { return encodeUTF8(String(value)); }
}

export class TextDecoder {
  constructor(encoding = 'utf-8', options = {}) {
    const name = String(encoding).trim().toLowerCase();
    if (!['utf8', 'utf-8', 'latin1', 'latin-1', 'iso-8859-1', 'windows-1252'].includes(name))
      throw new TypeError('Unsupported TextDecoder encoding');
    this.encoding = ['utf8', 'utf-8'].includes(name) ? 'utf-8' : 'windows-1252';
    this.fatal = !!options.fatal;
    this.ignoreBOM = !!options.ignoreBOM;
    this.started = false;
  }
  decode(value = [], options = {}) {
    const streaming = !!options.stream;
    const bytes = decoderInput(value, this.pending);
    if (this.encoding === 'windows-1252') return bytes.toString('latin1').replace(/[\x80-\x9f]/g,
      unit => String.fromCharCode(windows1252[unit.charCodeAt(0) - 0x80]));
    const end = streaming ? completeUTF8Length(bytes) : bytes.length;
    const complete = bytes.subarray(0, end);
    let text;
    try { text = this.fatal ? decodeStrictUTF8(complete) : decodeUTF8(complete); }
    catch (error) {
      if (!(error instanceof URIError)) throw error;
      this.pending = undefined;
      this.started = false;
      throw new TypeError('The encoded data was not valid for encoding utf-8');
    }
    this.pending = end === bytes.length ? undefined : Uint8Array.from(bytes.subarray(end));
    if (!this.started && text.length) {
      this.started = true;
      if (!this.ignoreBOM && text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    }
    if (!streaming) this.started = false;
    return text;
  }
}
