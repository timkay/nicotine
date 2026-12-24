import { randomBytes } from '../../secure-random/random.js';
import { utf8 } from '../text.js';
import { encodeText } from '../encode-text.js';
import { collectBytes } from '../../collect-bytes.js';

// Shared stream behavior; subclasses own native operations.
export class ConsoleAdapter {
  constructor(libcName) {
    this.windows = false;
    if (libcName) this.libc = Native.library(libcName);
  }

  randomBytes(size) { return randomBytes(size); }

  read(fd, size = 65536) {
    const bytes = new ArrayBuffer(size);
    const count = this.readInto(fd, bytes);
    if (count < 0) throw Error('Cannot read input');
    return count === bytes.byteLength ? bytes : bytes.transfer(count);
  }

  write(value, fd = 1) {
    let bytes = typeof value === 'string' ? this.outputText(value) : value;
    while (bytes.byteLength) {
      const count = this.writeBytes(fd, bytes);
      if (count <= 0) throw Error('Cannot write output');
      if (count === bytes.byteLength) return;
      bytes = bytes.slice(count);
    }
  }

  outputText(text) {
    return encodeText(text);
  }

  exit(status) {
    if (!Number.isInteger(status) || status < 0 || status > 255) status = 1;
    this.libc.void.exit(status);
  }

  print(text = '') { this.write(String(text) + '\n'); }

  error(text) { this.write(String(text) + '\n', 2); }

  *chunks(path = '-', size) {
    const stdin = path === '-';
    const fd = stdin ? 0 : this.open(path);
    try {
      for (;;) {
        const chunk = this.read(fd, size);
        if (!chunk.byteLength) break;
        yield chunk;
      }
    } finally { if (!stdin) this.close(fd); }
  }

  bytes(path = '-') {
    return collectBytes(this.chunks(path));
  }

  text(path = '-') { return utf8(this.bytes(path)); }
}
