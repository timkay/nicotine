import { fileTypeFromMode, PosixConsoleAdapter } from './posix.js';
import { utf8 } from '../text.js';
import { nativePath } from './posix-path.js';

const STATX_ATTR_MOUNT_ROOT = 0x2000n;
const STATX_MNT_ID = 0x1000;

export class LinuxConsoleAdapter extends PosixConsoleAdapter {
  constructor() {
    super('libc.so.6');
    this.pathLimit = 4096;
    this.directoryFlags = 0x90000; // O_DIRECTORY | O_CLOEXEC
    this.noFollowFlags = 0x20000 | 0x800; // O_NOFOLLOW | O_NONBLOCK
    this.terminalSizeRequest = 0x5413n;
  }

  errnoPointer() { return this.libc.ptr.__errno_location(); }

  environmentPointer() { return Native.library('libdl.so.2').ptr.dlsym(null, 'environ'); }

  list(path, decodeName = utf8, dirfd) {
    const names = [];
    const bytes = new Uint8Array(32768), data = new DataView(bytes.buffer);
    const fd = this.openDirectoryFd(path, dirfd);
    try {
      for (;;) {
        // Linux getdents64 returns a whole block of records, zero at EOF
        // and a negative result on failure, including after a partial list.
        const count = Number(this.libc.i64.getdents64(fd, bytes.buffer, BigInt(bytes.length)));
        if (!count) return names;
        if (count < 0) {
          const error = this.errno();
          if (error === 4) continue; // EINTR
          throw Error('Cannot finish listing ' + path + ': ' + this.libc.str.strerror(error));
        }
        for (let offset = 0; offset < count;) {
          // linux_dirent64 has a 16-bit d_reclen and a NUL-terminated d_name.
          const start = offset + 19;
          if (start >= count) throw Error('Incomplete directory entry: ' + path);
          const next = offset + data.getUint16(offset + 16, true);
          const end = bytes.indexOf(0, start);
          if (next > count || end <= start || end >= next) throw Error('Invalid directory entry: ' + path);
          names.push(decodeName(bytes.buffer.slice(start, end)));
          offset = next;
        }
      }
    } finally { this.close(fd); }
  }

  directoryCaseSensitive(path) {
    const argument = nativePath(path);
    const fd = this.pathLibrary(argument).open.variadic(2)(argument, 0x10000, 0); // O_DIRECTORY
    if (fd < 0) return true;
    try {
      const flags = new Uint32Array(1);
      const status = this.libc.ioctl.variadic(2)(fd, 0x80086601n, flags.buffer); // FS_IOC_GETFLAGS
      return status !== 0 || !(flags[0] & 0x40000000); // FS_CASEFOLD_FL
    } finally { this.close(fd); }
  }

  metadata(path, follow = true, typeOnly = false, label = path, options) {
    const buffer = new ArrayBuffer(256);
    const argument = nativePath(path);
    // Linux statx has an architecture-independent layout (glibc 2.28+).
    const result = this.pathLibrary(argument).statx(options?.dirfd ?? -100, argument,
      follow ? 0 : 0x100, 0x7ff | STATX_MNT_ID, buffer);
    if (result !== 0) return this.metadataFailure(this.errno(), label, options);
    const data = new DataView(buffer), type = fileTypeFromMode(data.getUint16(28, true));
    if (typeOnly) return type;
    const timestamp = offset => data.getBigInt64(offset, true) * 1000000000n + BigInt(data.getUint32(offset + 8, true));
    const device = data.getUint32(136, true) + ':' + data.getUint32(140, true);
    const inode = data.getBigUint64(32, true);
    const attributes = data.getBigUint64(8, true) & data.getBigUint64(56, true);
    return {...type, device, inode, id: device + ':' + inode,
      mountRoot: Boolean(attributes & STATX_ATTR_MOUNT_ROOT),
      mountId: data.getUint32(0, true) & STATX_MNT_ID ? data.getBigUint64(144, true) : null,
      size: data.getBigUint64(40, true), allocated: data.getBigUint64(48, true) * 512n,
      ioBlock: data.getUint32(4, true),
      links: data.getUint32(16, true), uid: data.getUint32(20, true), gid: data.getUint32(24, true),
      atimeNs: timestamp(64), ctimeNs: timestamp(96), mtimeNs: timestamp(112),
      rdevMajor: data.getUint32(128, true), rdevMinor: data.getUint32(132, true)};
  }

  create(path, append = false, mode = 438, truncate = true, exclusive = false) {
    const flags = 64 | 1 | (exclusive ? 128 : 0) | (append ? 1024 : truncate ? 512 : 0);
    const argument = nativePath(path);
    const fd = this.pathLibrary(argument).open.variadic(2)(argument, flags, mode);
    if (fd < 0) throw this.libcError(`Cannot write ${path}`);
    return fd;
  }
}

export { LinuxConsoleAdapter as Adapter };
