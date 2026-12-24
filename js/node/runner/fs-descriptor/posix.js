import {host} from '../host.js';

export class PosixDescriptors {
  constructor() {
    this.mac = nicotine.platform === 'macos' || nicotine.platform === 'ios';
    this.libc = Native.library(this.mac ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6');
  }
  open(path, flags, mode) { return this.libc.open.variadic(2)(path, flags, mode); }
  close(fd) { return this.libc.close(fd); }
  chmod(fd, mode) { return this.libc.fchmod(fd, mode); }
  read(fd, bytes, position) {
    return Number(position === null ? this.libc.i64.read(fd, bytes, BigInt(bytes.byteLength))
      : this.libc.i64.pread(fd, bytes, BigInt(bytes.byteLength), BigInt(position)));
  }
  write(fd, bytes, position) {
    return Number(position === null ? this.libc.i64.write(fd, bytes, BigInt(bytes.byteLength))
      : this.libc.i64.pwrite(fd, bytes, BigInt(bytes.byteLength), BigInt(position)));
  }
  stat(fd) {
    const buffer = new ArrayBuffer(256), data = new DataView(buffer);
    const time = offset => data.getBigInt64(offset, true) * 1000000000n + BigInt(data.getUint32(offset + 8, true));
    if (this.mac) {
      if (this.libc.fstat(fd, buffer) !== 0) return null;
      return {mode:data.getUint16(4,true), inode:data.getBigUint64(8,true), links:data.getUint16(6,true),
        uid:data.getUint32(16,true), gid:data.getUint32(20,true), size:data.getBigInt64(96,true),
        allocated:data.getBigInt64(104,true)*512n, atimeNs:time(32), mtimeNs:time(48), ctimeNs:time(64), birthtimeNs:time(80)};
    }
    // AT_EMPTY_PATH inspects the descriptor itself, including an unlinked file.
    if (this.libc.statx(fd, '', 0x1000, 0x7ff, buffer) !== 0) return null;
    return {mode:data.getUint16(28,true), inode:data.getBigUint64(32,true), links:data.getUint32(16,true),
      uid:data.getUint32(20,true), gid:data.getUint32(24,true), size:data.getBigUint64(40,true),
      allocated:data.getBigUint64(48,true)*512n, atimeNs:time(64), mtimeNs:time(112), ctimeNs:time(96)};
  }
  errno() { return host().errno(); }
}

export {PosixDescriptors as Descriptors};

export const openConstants = nicotine.platform === 'macos' || nicotine.platform === 'ios'
  ? {O_RDONLY:0, O_WRONLY:1, O_RDWR:2, O_CREAT:0x200, O_EXCL:0x800, O_TRUNC:0x400, O_APPEND:8,
    O_NOFOLLOW:0x100, O_DIRECTORY:0x100000, O_NONBLOCK:4, O_SYNC:0x80}
  : {O_RDONLY:0, O_WRONLY:1, O_RDWR:2, O_CREAT:64, O_EXCL:128, O_TRUNC:512, O_APPEND:1024,
    O_NOFOLLOW:0x20000, O_DIRECTORY:0x10000, O_NONBLOCK:0x800, O_SYNC:0x101000};

// POSIX console file operations already use the paths supplied by Node.
export function fileHost(io) { return io; }
