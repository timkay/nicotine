import { wideText, utf8 } from '../text.js';

export class ConsoleMetadata {
  constructor(io) { this.io = io; this.users = new Map(); this.groups = new Map(); this.timezones = new Map(); }

  string(pointer, unicode = false) {
    const buffer = this.stringBytes(pointer, unicode);
    return unicode ? wideText(buffer) : utf8(buffer);
  }

  stringBytes(pointer, unicode = false) {
    const libc = this.io.libc;
    const length = Number(unicode ? libc.u64.wcslen(pointer) : libc.u64.strlen(pointer));
    const buffer = new ArrayBuffer(length * (unicode ? 2 : 1));
    libc.ptr.memcpy(buffer, pointer, BigInt(buffer.byteLength));
    return buffer;
  }
}
