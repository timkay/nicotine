import { ConsoleMetadata } from './metadata.js';
import { utf8 } from '../text.js';
import { nativePath } from './posix-path.js';

export class PosixMetadata extends ConsoleMetadata {
  account(id, group) {
    const names = group ? this.groups : this.users;
    if (names.has(id)) return names.get(id);
    const libc = this.io.libc;
    const entry = group ? libc.ptr.getgrgid(id | 0) : libc.ptr.getpwuid(id | 0);
    let name = String(id);
    if (!Native.isNull(entry)) {
      // pw_name/gr_name is the first pointer in both POSIX account records.
      const slot = new BigUint64Array(1);
      libc.ptr.memcpy(slot.buffer, entry, 8n);
      name = this.string(Native.pointer(slot[0]));
    }
    names.set(id, name);
    return name;
  }

  owners(path, info, numeric) {
    return numeric ? [String(info.uid), String(info.gid)]
      : [this.account(info.uid, false), this.account(info.gid, true)];
  }

  readlink(path) {
    return utf8(this.readlinkBytes(path));
  }

  readlinkBytes(path, label = path, dirfd) {
    const argument = nativePath(path);
    const libc = this.io.pathLibrary(argument);
    for (let size = 256; size <= 1048576; size *= 2) {
      const buffer = new ArrayBuffer(size);
      const length = Number(dirfd === undefined
        ? libc.i64.readlink(argument, buffer, BigInt(size))
        : libc.i64.readlinkat(dirfd, argument, buffer, BigInt(size)));
      if (length < 0) throw Error('Cannot read link: ' + label);
      if (length < size) return buffer.transfer(length);
    }
    throw Error('Link target is too long');
  }

  localTime() { return null; }

  terminal() {
    const io = this.io;
    if (!io.libc.isatty(1)) return {active: false, width: 80};
    const size = new Uint16Array(4);
    const result = io.libc.ioctl.variadic(2)(1, io.terminalSizeRequest, size.buffer);
    return {active: true, width: result === 0 && size[1] ? size[1] : 80};
  }
}
