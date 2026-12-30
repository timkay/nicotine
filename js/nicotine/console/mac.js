import { fileTypeFromMode, PosixConsoleAdapter } from './posix.js';
import { utf8 } from '../text.js';
import { nativePath, nativePathPair } from './posix-path.js';

export class MacConsoleAdapter extends PosixConsoleAdapter {
  constructor() {
    super('/usr/lib/libSystem.B.dylib');
    this.pathLimit = 1024;
    this.directoryFlags = 0x1100000; // O_DIRECTORY | O_CLOEXEC
    this.noFollowFlags = 0x100 | 4; // O_NOFOLLOW | O_NONBLOCK
    this.terminalSizeRequest = 0x40087468n;
  }

  errnoPointer() { return this.libc.ptr.__error(); }

  environmentPointer() { return this.libc.ptr._NSGetEnviron(); }

  link(source, target) {
    // Darwin link() follows a final symlink. linkat() with neither
    // AT_SYMLINK_FOLLOW nor a directory descriptor links the entry itself.
    const [from, to] = nativePathPair(source, target);
    const cwd = -2; // AT_FDCWD
    if (this.pathLibrary(from).linkat(cwd, from, cwd, to, 0) !== 0)
      throw this.libcError(`Cannot link ${source} to ${target}`);
  }

  list(path, decodeName = utf8, dirfd) {
    const names = [];
    let directory;
    if (dirfd === undefined) {
      const argument = nativePath(path);
      directory = this.pathLibrary(argument).ptr.opendir(argument);
    } else {
      const fd = this.openDirectoryFd(path, dirfd);
      directory = this.libc.ptr.fdopendir(fd);
      if (Native.isNull(directory)) this.close(fd);
    }
    if (Native.isNull(directory)) throw Error(`Cannot list ${path}`);
    try {
      const slot = this.errnoPointer(), error = new Int32Array(1);
      const pointerCalls = this.libc.ptr;
      for (;;) {
        // readdir returns null both at EOF and on error. A name decoder
        // may set errno between entries, so clear it before each read.
        pointerCalls.memcpy(slot, error.buffer, 4n);
        const entry = pointerCalls.readdir(directory);
        if (Native.isNull(entry)) {
          pointerCalls.memcpy(error.buffer, slot, 4n);
          if (error[0]) throw Error(`Cannot finish listing ${path}: ${this.libc.str.strerror(error[0])}`);
          break;
        }
        const pointer = Native.pointer(Native.address(entry) + 21n); // Darwin dirent.d_name
        const length = Number(this.libc.u64.strlen(pointer));
        const bytes = new ArrayBuffer(length);
        pointerCalls.memcpy(bytes, pointer, BigInt(length));
        names.push(decodeName(bytes));
      }
    } finally { this.libc.closedir(directory); }
    return names;
  }

  directoryCaseSensitive(path) {
    const argument = nativePath(path);
    return this.pathLibrary(argument).i64.pathconf(argument, 11) !== 0n; // _PC_CASE_SENSITIVE
  }

  metadata(path, follow = true, typeOnly = false, label = path, options) {
    const buffer = new ArrayBuffer(256);
    const argument = nativePath(path);
    const libc = this.pathLibrary(argument);
    // Darwin's 64-bit struct stat: dev(0), mode(4), inode(8), size(96).
    const result = options?.dirfd !== undefined
      ? libc.fstatat(options.dirfd, argument, buffer, follow ? 0 : 0x20) // AT_SYMLINK_NOFOLLOW
      : follow ? libc.stat(argument, buffer) : libc.lstat(argument, buffer);
    if (result !== 0) return this.metadataFailure(this.errno(), label, options);
    const data = new DataView(buffer), type = fileTypeFromMode(data.getUint16(4, true));
    if (typeOnly) return type;
    const timestamp = offset => data.getBigInt64(offset, true) * 1000000000n + BigInt(data.getUint32(offset + 8, true));
    const device = String(data.getUint32(0, true)), inode = data.getBigUint64(8, true);
    const rdev = data.getUint32(24, true);
    return {...type, device, inode, id: device + ':' + inode,
      size: data.getBigInt64(96, true), allocated: data.getBigInt64(104, true) * 512n,
      ioBlock: data.getInt32(112, true),
      links: data.getUint16(6, true), uid: data.getUint32(16, true), gid: data.getUint32(20, true),
      atimeNs: timestamp(32), mtimeNs: timestamp(48), ctimeNs: timestamp(64),
      rdevMajor: rdev >>> 24, rdevMinor: rdev & 0xffffff};
  }

  create(path, append = false, mode = 438, truncate = true, exclusive = false) {
    const flags = 0x200 | 1 | (exclusive ? 0x800 : 0) | (append ? 8 : truncate ? 0x400 : 0);
    const argument = nativePath(path);
    const fd = this.pathLibrary(argument).open.variadic(2)(argument, flags, mode);
    if (fd < 0) throw this.libcError(`Cannot write ${path}`);
    return fd;
  }
}

export { MacConsoleAdapter as Adapter };
