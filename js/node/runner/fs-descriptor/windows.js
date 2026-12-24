import {wide} from '../../../nicotine/text.js';
import {host} from '../host.js';

export class WindowsDescriptors {
  constructor() {
    this.libc = Native.library('msvcrt.dll');
    this.kernel = Native.library('kernel32.dll');
  }
  open(path, flags, mode) {
    // Binary and noninheritable descriptors match Node/libuv's Windows opens.
    return this.libc._wopen.variadic(2)(wide(host().resolvePath(path)), flags | 0x8080, mode & 0o600);
  }
  close(fd) { return this.libc._close(fd); }
  chmod(fd, mode) {
    const handle = this.libc.i64._get_osfhandle(fd), basic = new ArrayBuffer(40), data = new DataView(basic);
    if (handle === -1n) return -1;
    if (!this.kernel.GetFileInformationByHandleEx(handle, 0, basic, 40)) return this.windowsFailure();
    const attributes = data.getUint32(32,true);
    data.setUint32(32, mode & 0o200 ? attributes & ~1 : attributes | 1, true);
    return this.kernel.SetFileInformationByHandle(handle, 0, basic, 40) ? 0 : this.windowsFailure();
  }
  windowsFailure() {
    const code = this.kernel.GetLastError();
    this.libc._set_errno(({2:2, 3:2, 5:13, 6:9, 32:13, 87:22})[code] || 5);
    return -1;
  }
  read(fd, bytes, position) {
    if (position === null) return this.libc._read(fd, bytes, bytes.byteLength);
    const previous = this.libc.i64._lseeki64(fd, 0n, 1);
    if (previous < 0n || this.libc.i64._lseeki64(fd, BigInt(position), 0) < 0n) return -1;
    try { return this.libc._read(fd, bytes, bytes.byteLength); }
    finally { this.libc.i64._lseeki64(fd, previous, 0); }
  }
  write(fd, bytes, position) {
    if (position === null) return this.libc._write(fd, bytes, bytes.byteLength);
    const previous = this.libc.i64._lseeki64(fd, 0n, 1);
    if (previous < 0n || this.libc.i64._lseeki64(fd, BigInt(position), 0) < 0n) return -1;
    try { return this.libc._write(fd, bytes, bytes.byteLength); }
    finally { this.libc.i64._lseeki64(fd, previous, 0); }
  }
  stat(fd) {
    const buffer = new ArrayBuffer(64), data = new DataView(buffer);
    if (this.libc._fstat64(fd, buffer) !== 0) return null;
    return {mode:data.getUint16(6,true), inode:BigInt(data.getUint16(4,true)), links:data.getInt16(8,true),
      uid:data.getInt16(10,true), gid:data.getInt16(12,true), size:data.getBigInt64(24,true),
      atimeNs:data.getBigInt64(32,true)*1000000000n, mtimeNs:data.getBigInt64(40,true)*1000000000n,
      ctimeNs:data.getBigInt64(48,true)*1000000000n};
  }
  errno() { return host().errno(); }
}

export {WindowsDescriptors as Descriptors};
export {windowsFileHost as fileHost} from '../windows-file-host.js';

export const openConstants = {O_RDONLY:0, O_WRONLY:1, O_RDWR:2, O_CREAT:0x100, O_EXCL:0x400, O_TRUNC:0x200, O_APPEND:8};
