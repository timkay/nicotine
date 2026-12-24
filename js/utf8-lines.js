import {joinBytes} from './bytes.js';
import {decodeUTF8} from './utf8.js';

// Pipe reads can split a line anywhere, including inside a UTF-8 character.
export class UTF8Lines {
  constructor(maxBytes = Infinity, overflowMessage = 'UTF-8 line exceeds size limit') {
    this.maxBytes = maxBytes;
    this.overflowMessage = overflowMessage;
    this.fragments = [];
    this.length = 0;
  }

  *read(bytes) {
    for (let start = 0; start < bytes.length;) {
      const end = bytes.indexOf(10, start);
      const part = bytes.subarray(start, end < 0 ? bytes.length : end);
      this.length += part.length;
      if (this.length > this.maxBytes) throw Error(this.overflowMessage);
      if (end < 0) {
        this.fragments.push(Uint8Array.from(part));
        return;
      }
      const line = this.fragments.length ? joinBytes([...this.fragments, part], this.length) : part;
      this.fragments.length = 0;
      this.length = 0;
      yield decodeUTF8(line);
      start = end + 1;
    }
  }
}
