import { PosixReloadAdapter } from './posix.js';
import { executableImage } from './image.js';

export class Adapter extends PosixReloadAdapter {
  constructor() { super('libc.so.6'); }

  errno() {
    const value = new Int32Array(1);
    this.libc.ptr.memcpy(value.buffer, this.libc.ptr.__errno_location(), 4n);
    return value[0];
  }

  executableIdentity(path) {
    this.checkExecutablePermission(path);
    const {view, check, range, u16, u32, u64} = executableImage(path);
    check(u32(0) === 0x464c457f && view.getUint8(4) === 2 && view.getUint8(5) === 1);
    check([2, 3].includes(u16(16)) && u32(20) === 1 && u16(52) === 64);
    const offset = u64(32), stride = u16(54), count = u16(56), entry = u64(24);
    check(stride === 56 && count > 0 && count < 65535);
    range(offset, stride * count);
    let executableEntry = false;
    for (let index = 0; index < count; index++) {
      const header = offset + index * stride;
      const size = u64(header + 32), address = u64(header + 16);
      range(u64(header + 8), size);
      // PT_LOAD, PF_X: the entry must lie in file-backed executable code.
      if (u32(header) === 1 && (u32(header + 4) & 1) && entry >= address && entry - address < size)
        executableEntry = true;
    }
    check(executableEntry);
    return 'elf64:' + u16(18);
  }

  fingerprint(path) {
    const buffer = new ArrayBuffer(256), value = new DataView(buffer);
    if (this.libc.statx(-100, path, 0, 0x7ff, buffer)) return null;
    // File identity, size, mtime and ctime. Reading does not change this stamp.
    return [value.getUint32(136, true), value.getUint32(140, true),
      value.getBigUint64(32, true), value.getBigUint64(40, true),
      value.getBigInt64(112, true), value.getUint32(120, true),
      value.getBigInt64(96, true), value.getUint32(104, true)].join(':');
  }
}
