import { PosixReloadAdapter } from './posix.js';
import { executableImage } from './image.js';

export class Adapter extends PosixReloadAdapter {
  constructor() { super('/usr/lib/libSystem.B.dylib'); }

  errno() {
    const value = new Int32Array(1);
    this.libc.ptr.memcpy(value.buffer, this.libc.ptr.__error(), 4n);
    return value[0];
  }

  executableIdentity(path) {
    this.checkExecutablePermission(path);
    const {check, range, u32, u64} = executableImage(path);
    check(u32(0) === 0xfeedfacf && u32(12) === 2); // MH_MAGIC_64, MH_EXECUTE
    const count = u32(16), commandsEnd = 32 + u32(20);
    range(32, commandsEnd - 32);
    let header = 32, entry = null;
    const code = [];
    for (let index = 0; index < count; index++) {
      check(header + 8 <= commandsEnd);
      const command = u32(header), size = u32(header + 4);
      check(size >= 8 && size % 8 === 0 && size <= commandsEnd - header);
      if (command === 0x19) { // LC_SEGMENT_64
        check(size >= 72);
        const offset = u64(header + 40), length = u64(header + 48);
        range(offset, length);
        if (u32(header + 60) & 4) code.push([offset, length]); // VM_PROT_EXECUTE
      } else if (command === 0x80000028) { // LC_MAIN
        check(size >= 24);
        entry = u64(header + 8);
      } else if (command === 0x1d) { // LC_CODE_SIGNATURE's embedded bytes
        check(size >= 16);
        range(u32(header + 8), u32(header + 12));
      }
      header += size;
    }
    check(header === commandsEnd && entry !== null &&
      code.some(([offset, size]) => entry >= offset && entry - offset < size));
    return 'mach64:' + u32(4);
  }

  fingerprint(path) {
    const buffer = new ArrayBuffer(256), value = new DataView(buffer);
    if (this.libc.stat(path, buffer)) return null;
    // Darwin's 64-bit stat layout, used by both supported Mac architectures.
    return [value.getUint32(0, true), value.getBigUint64(8, true),
      value.getBigInt64(96, true), value.getBigInt64(48, true),
      value.getBigInt64(56, true), value.getBigInt64(64, true),
      value.getBigInt64(72, true)].join(':');
  }
}
