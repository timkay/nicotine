import { Buffer } from './buffer.js';
import { utf8Tail } from '../utf8-chunks.js';
import { decoderInput } from './decoder-input.js';

export class StringDecoder {
  constructor(encoding = 'utf8') {
    const name = String(encoding).toLowerCase().replaceAll('-', '');
    this.encoding = name === 'utf8' ? 'utf8' : ['utf16le', 'ucs2'].includes(name) ? 'utf16le' :
      name === 'binary' ? 'latin1' : name;
    if (!Buffer.isEncoding(this.encoding)) {
      const error = new TypeError('Unknown encoding: ' + encoding);
      error.code = 'ERR_UNKNOWN_ENCODING';
      throw error;
    }
    this.pending = Buffer.alloc(0);
  }
  write(input) {
    if (typeof input === 'string') return input;
    const bytes = decoderInput(input, this.pending);
    let retained = 0;
    if (this.encoding === 'utf8') retained = utf8Tail(bytes);
    else if (this.encoding === 'utf16le') {
      retained = bytes.length % 2;
      const end = bytes.length - retained;
      if (end >= 2 && (!retained || this.pending.length === 2)) {
        const unit = bytes[end - 2] | bytes[end - 1] << 8;
        if (unit >= 0xd800 && unit <= 0xdbff) retained += 2;
      }
    } else if (this.encoding === 'base64' || this.encoding === 'base64url') retained = bytes.length % 3;
    const end = bytes.length - retained;
    this.pending = Buffer.from(bytes.subarray(end));
    return bytes.subarray(0, end).toString(this.encoding);
  }
  end(input) {
    const text = input === undefined ? '' : this.write(input);
    const tail = this.pending.toString(this.encoding);
    this.pending = Buffer.alloc(0);
    return text + tail;
  }
}

export default {StringDecoder};
