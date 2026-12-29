import { ConsoleAdapter } from './base.js';
import { PosixMetadata } from './posix-metadata.js';
import { decodePosixPath, encodePosixPath, nativePath, nativePathPair } from './posix-path.js';
import { bufferOf } from '../../bytes.js';
import { utf8 } from '../text.js';

export function fileTypeFromMode(mode) {
  const type = mode & 0xf000;
  return {mode, directory: type === 0x4000, regular: type === 0x8000, symlink: type === 0xa000};
}

export class PosixConsoleAdapter extends ConsoleAdapter {
  constructor(library) {
    super(library);
    this.libraryName = library;
    this.details = new PosixMetadata(this);
  }

  pathLibrary(path) {
    // Buffer paths and strings require separate cached native argument types.
    if (path instanceof ArrayBuffer) return this.bytePathLibc ??= Native.library(this.libraryName);
    return this.libc;
  }

  readInto(fd, bytes) {
    return Number(this.libc.i64.read(fd, bytes, BigInt(bytes.byteLength)));
  }

  writeBytes(fd, bytes) {
    return Number(this.libc.i64.write(fd, bytes, BigInt(bytes.byteLength)));
  }

  outputText(text) {
    return bufferOf(encodePosixPath(text));
  }

  open(path) {
    const argument = nativePath(path);
    const fd = this.pathLibrary(argument).open.variadic(2)(argument, 0, 0);
    if (fd < 0) throw Error(`Cannot open ${path}`);
    return fd;
  }

  openWritableIfPresent(path) {
    const argument = nativePath(path);
    const fd = this.pathLibrary(argument).open.variadic(2)(argument, 1, 0); // O_WRONLY
    if (fd >= 0) return fd;
    if (this.errno() === 2) return null; // ENOENT
    throw Error(`Cannot open for writing: ${path}`);
  }

  close(fd) { return this.libc.close(fd); }

  seek(fd, offset, origin = 0) {
    const position = this.libc.i64.lseek(fd, BigInt(offset), origin);
    if (position < 0n) throw Error('Cannot seek file');
    return position;
  }

  resize(fd, size) {
    const result = this.libc.ftruncate(fd, BigInt(size));
    if (result) throw Error('Cannot resize file');
  }

  sync(fd) {
    if (this.libc.fsync(fd) !== 0) throw Error('Cannot synchronize file');
  }

  setEnvironment(name, value) {
    if (!name || /[=\0]/.test(name) || (value !== null && value.includes('\0'))) throw Error('Invalid environment assignment');
    let result;
    if (value === null) {
      const argument = nativePath(name);
      result = this.pathLibrary(argument).unsetenv(argument);
    } else {
      const [key, text] = nativePathPair(name, value);
      result = this.pathLibrary(key).setenv(key, text, 1);
    }
    if (result) throw Error('Cannot set environment variable: ' + name);
  }

  errno() {
    const pointer = this.errnoPointer();
    const buffer = new ArrayBuffer(4);
    this.libc.ptr.memcpy(buffer, pointer, 4n);
    return new DataView(buffer).getInt32(0, true);
  }

  metadataFailure(error, label, options) {
    if (options?.required) throw Error(label + ': ' + this.libc.str.strerror(error));
    if (error === 2 || (error === 20 && !options?.onlyMissing)) return null;
    if (error === 20) throw Error('Not a directory: ' + label);
    throw Error('Cannot inspect ' + label);
  }

  pathError(message) {
    const errno = this.errno();
    const error = Error(message);
    if (errno === (nicotine.platform === 'macos' ? 62 : 40)) error.code = 'ELOOP';
    return error;
  }

  rename(from, to) {
    const paths = nativePathPair(from, to);
    const result = this.pathLibrary(paths[0]).rename(...paths);
    if (result) {
      const error = Error(`Cannot move ${from} to ${to}`);
      error.code = this.errno() === 18 ? 'EXDEV' : 'RENAME';
      throw error;
    }
  }

  mkdir(path, mode = 511) {
    const argument = nativePath(path);
    const result = this.pathLibrary(argument).mkdir(argument, mode);
    if (result !== 0) throw Error(`Cannot create directory ${path}`);
  }

  chmod(path, mode) {
    const argument = nativePath(path);
    const result = this.pathLibrary(argument).chmod(argument, mode);
    if (result !== 0) throw Error('Cannot change permissions: ' + path);
  }

  access(path, mode = 0, label = path) {
    const argument = nativePath(path);
    if (this.pathLibrary(argument).access(argument, mode) !== 0) throw this.pathError('Cannot access: ' + label);
  }

  link(source, target) {
    const paths = nativePathPair(source, target);
    const failed = this.pathLibrary(paths[0]).link(...paths) !== 0;
    if (failed) throw Error(`Cannot link ${source} to ${target}`);
  }


  rmdir(path) {
    const argument = nativePath(path);
    if (this.pathLibrary(argument).rmdir(argument) !== 0)
      throw Error(`Cannot remove directory ${path}`);
  }

  unlink(path) {
    const argument = nativePath(path);
    if (this.pathLibrary(argument).unlink(argument) !== 0)
      throw Error(`Cannot remove ${path}`);
  }

  exists(path) { return this.libc.access(path, 0) === 0; }

  cwd() {
    const buffer = new ArrayBuffer(65536);
    const result = this.libc.ptr.getcwd(buffer, 65536n);
    if (Native.isNull(result)) throw Error('Cannot determine current directory');
    const bytes = new Uint8Array(buffer);
    return decodePosixPath(bytes.subarray(0, bytes.indexOf(0)));
  }

  executable(path) {
    if (this.isDirectory(path)) return false;
    const argument = nativePath(path);
    return this.pathLibrary(argument).access(argument, 1) === 0;
  }

  environment(name, decode) {
    const argument = nativePath(name);
    const libc = this.pathLibrary(argument);
    if (!decode) return libc.str.getenv(argument);
    const pointer = libc.ptr.getenv(argument);
    return Native.isNull(pointer) ? null : decode(this.details.stringBytes(pointer));
  }

  touch(path, noCreate = false) {
    if (!noCreate && !this.exists(path)) {
      const fd = this.create(path, true);
      this.close(fd);
    }
    const result = this.libc.utime(path, null);
    if (result && (!noCreate || this.errno() !== 2)) throw Error('Cannot set modification time: ' + path);
  }

  isDirectory(path) {
    // A searchable directory may allow access to known entries without allowing listing.
    try { return Boolean(this.metadata(path, true, true)?.directory); }
    catch { return false; }
  }

  execute(program, args) {
    // Separate argv elements are passed directly; no shell or generated code.
    const strings = [program, ...args].map(value => {
      if (value.includes('\0')) throw Error('NUL in process argument');
      return encodePosixPath(value + '\0').buffer;
    });
    const pointers = new BigUint64Array([...strings.map(value => Native.address(value)), 0n]);
    const executable = nativePath(program);
    const libc = this.pathLibrary(executable);
    const child = this.libc.fork();
    if (child < 0) throw Error('Cannot create process');
    if (child === 0) {
      libc.execvp(executable, pointers.buffer);
      const error = this.errno();
      // This child failed to exec. Preserve its launch status even if writing
      // to a broken stderr pipe would otherwise terminate it with SIGPIPE.
      try {
        this.libc.ptr.signal(13, 1n); // SIGPIPE, SIG_IGN
        this.error('Cannot execute ' + program);
      } finally {
        this.libc.void._exit(error === 2 ? 127 : 126);
      }
    }
    const status = new Int32Array(1);
    for (;;) {
      if (this.libc.waitpid(child, status.buffer, 0) === child) break;
      if (this.errno() !== 4) throw Error('Cannot wait for child process'); // EINTR retries.
    }
    const signal = status[0] & 127;
    return signal ? 128 + signal : (status[0] >> 8) & 255;
  }

  environments(decodeEntry = utf8) {
    const entries = [];
    const slot = this.environmentPointer();
    if (Native.isNull(slot)) throw Error('Cannot read environment');
    const pointerBytes = new ArrayBuffer(8);
    this.libc.ptr.memcpy(pointerBytes, slot, 8n);
    let address = new DataView(pointerBytes).getBigUint64(0, true);
    for (;;) {
      this.libc.ptr.memcpy(pointerBytes, Native.pointer(address), 8n);
      const value = new DataView(pointerBytes).getBigUint64(0, true);
      if (!value) break;
      const pointer = Native.pointer(value);
      const length = Number(this.libc.u64.strlen(pointer));
      const bytes = new ArrayBuffer(length);
      this.libc.ptr.memcpy(bytes, pointer, BigInt(length));
      entries.push(decodeEntry(bytes));
      address += 8n;
    }
    return entries;
  }

  openDirectoryFd(path, dirfd) {
    const argument = nativePath(path);
    const libc = this.pathLibrary(argument);
    const fd = dirfd === undefined
      ? libc.open.variadic(2)(argument, this.directoryFlags, 0)
      : libc.openat.variadic(3)(dirfd, argument, this.directoryFlags, 0);
    if (fd < 0) throw Error('Cannot open directory: ' + path);
    return fd;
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
      for (;;) {
        const entry = this.libc.ptr.readdir(directory);
        if (Native.isNull(entry)) break;
        const pointer = Native.pointer(Native.address(entry) + this.directoryNameOffset);
        const length = Number(this.libc.u64.strlen(pointer));
        const bytes = new ArrayBuffer(length);
        this.libc.ptr.memcpy(bytes, pointer, BigInt(length));
        names.push(decodeName(bytes));
      }
    } finally { this.libc.closedir(directory); }
    return names;
  }

  realpath(path) {
    return utf8(this.realpathBytes(path));
  }

  realpathForLookup(path) {
    return decodePosixPath(this.realpathBytes(path));
  }

  realpathBytes(path, label = path) {
    const argument = nativePath(path);
    const libc = this.pathLibrary(argument);
    const pointer = libc.ptr.realpath(argument, null);
    if (Native.isNull(pointer)) throw this.pathError('Cannot resolve path: ' + label);
    try { return this.details.stringBytes(pointer); }
    finally { libc.void.free(pointer); }
  }

  symlink(target, path, directory = false) {
    let nativeTarget = target;
    if (target instanceof ArrayBuffer) {
      const terminated = new Uint8Array(target.byteLength + 1);
      terminated.set(new Uint8Array(target));
      nativeTarget = terminated.buffer;
    }
    const paths = nativePathPair(nativeTarget, path);
    if (this.pathLibrary(paths[0]).symlink(...paths) !== 0)
      throw Error('Cannot create symbolic link: ' + path);
  }

  sleepMicroseconds(duration) { this.libc.usleep(duration); }

  umask(value) { return this.libc.umask(value); }

  terminalName() {
    const pointer = this.libc.ptr.ttyname(0);
    return Native.isNull(pointer) ? null : this.details.string(pointer);
  }

  enableANSI() {} // POSIX terminals already interpret ANSI output.

}
