import { readErrno } from './errno.js';
// Small JavaScript filesystem operations used by installation and app extraction.
import { File } from './file.js';
import { wide, wideText, utf8 } from './text.js';
import { executableApplication } from './process.js';
import { encodeText } from './encode-text.js';

let temporarySequence = 0;

export class Storage {
  constructor() {
    this.windows = nicotine.platform === 'windows';
    this.libc = Native.library(this.windows ? 'msvcrt.dll' : (nicotine.platform === 'macos' || nicotine.platform === 'ios') ? '/usr/lib/libSystem.B.dylib' : nicotine.platform === 'android' ? 'libc.so' : 'libc.so.6');
    this.kernel = this.windows ? Native.library('kernel32.dll') : null;
  }
  environment(name) {
    if (!this.windows) return this.libc.str.getenv(name) || '';
    const buffer = new Uint16Array(32768);
    const size = this.kernel.GetEnvironmentVariableW(wide(name), buffer.buffer, buffer.length);
    return size > 0 && size < buffer.length ? String.fromCharCode(...buffer.subarray(0, size)) : '';
  }
  setEnvironment(name, value) {
    const success = this.windows
      ? this.kernel.SetEnvironmentVariableW(wide(name), value === null ? null : wide(value)) !== 0
      : (value === null ? this.libc.unsetenv(name) : this.libc.setenv(name, value, 1)) === 0;
    if (!success) throw Error('Cannot set environment variable ' + name);
  }
  userDirectory() {
    const platform = nicotine.platform;
    const home = this.environment(this.windows ? 'LOCALAPPDATA' : 'HOME');
    const xdgDataHome = !this.windows && platform !== 'macos' && platform !== 'ios'
      ? this.environment('XDG_DATA_HOME') : '';
    if (!home && !(platform === 'linux' && xdgDataHome)) throw Error('Cannot find your user directory');
    if (platform === 'ios') {
      // Retain older device data and use the filesystem's canonical spelling
      // on simulators whose volume treats Nicotine/nicotine as one directory.
      try { return this.realpath(home + '/Library/Application Support/nicotine'); }
      catch (_) { return home + '/Library/Application Support/Nicotine'; }
    }
    return this.windows ? home + '/Nicotine' : platform === 'macos' ? home + '/Library/Application Support/Nicotine'
      : (xdgDataHome || home + '/.local/share') + '/nicotine';
  }
  // Ask the filesystem for the existing name. Lowercasing paths would merge
  // different files on case-sensitive volumes; textual normalization also
  // misses symlinks and the historical Nicotine/nicotine directory spelling.
  realpath(path) {
    if (!this.windows) {
      const pointer = this.libc.ptr.realpath(path, null);
      if (Native.isNull(pointer)) throw Error('Cannot resolve path: ' + path);
      try {
        const length = Number(this.libc.u64.strlen(pointer));
        const bytes = new ArrayBuffer(length);
        this.libc.ptr.memcpy(bytes, pointer, BigInt(length));
        return utf8(bytes);
      } finally { this.libc.void.free(pointer); }
    }
    const handle = this.kernel.ptr.CreateFileW(wide(path), 0, 7, null, 3, 0x02000000, null);
    if (Native.address(handle) === 0xffffffffffffffffn) throw Error('Cannot resolve path: ' + path);
    try {
      const size = this.kernel.u32.GetFinalPathNameByHandleW(handle, null, 0, 0);
      if (!size) throw Error('Cannot resolve path: ' + path);
      const buffer = new ArrayBuffer((size + 1) * 2);
      const length = this.kernel.u32.GetFinalPathNameByHandleW(handle, buffer, size + 1, 0);
      if (!length || length > size) throw Error('Cannot resolve path: ' + path);
      const result = wideText(buffer);
      return result.startsWith('\\\\?\\UNC\\') ? '\\\\' + result.slice(8) : result.replace(/^\\\\\?\\/, '');
    } finally { this.kernel.CloseHandle(handle); }
  }

  samePath(left, right) {
    if (typeof left !== 'string' || typeof right !== 'string') return false;
    if (left === right) return true;
    try { return this.realpath(left) === this.realpath(right); }
    catch (_) { return false; }
  }
  directoryPrefix(path) {
    const slash = path.lastIndexOf('/');
    const end = this.windows ? Math.max(slash, path.lastIndexOf('\\')) : slash;
    if (end >= 0) return path.slice(0, end + 1);
    return this.windows && /^[A-Za-z]:/.test(path) ? path.slice(0, 2) : '';
  }
  parentDirectory(path) {
    const prefix = this.directoryPrefix(path);
    return prefix.endsWith(':') ? prefix + '.' : prefix || '.';
  }
  ensureParent(path) {
    const parent = this.parentDirectory(path);
    if (parent !== '.') this.mkdir(parent);
  }
  // Keep the lock file in place so every contender opens the same inode.
  // The caller releases the lock after its synchronous or asynchronous work.
  tryLock(path) {
    this.ensureParent(path);
    if (this.windows) {
      const handle = this.kernel.ptr.CreateFileW(wide(path), Native.u32(0xc0000000), 0, null, 4, 0x80, null);
      if (Native.address(handle) !== 0xffffffffffffffffn) return () => this.kernel.CloseHandle(handle);
      if (this.kernel.GetLastError() === 32) return null;
      throw Error('Cannot lock ' + path);
    }
    const file = this.libc.ptr.fopen(path, 'a+b');
    if (Native.isNull(file)) throw Error('Cannot lock ' + path);
    const descriptor = this.libc.fileno(file);
    // A spawned updater must not inherit the caller's lock across exec.
    if (this.libc.fcntl.variadic(2)(descriptor, 2, 1) !== 0) {
      this.libc.fclose(file);
      throw Error('Cannot protect lock descriptor ' + path);
    }
    const busy = ['macos', 'ios'].includes(nicotine.platform) ? 35 : 11;
    for (;;) {
      if (this.libc.flock(descriptor, 6) === 0) return () => this.libc.fclose(file);
      const code = this.errno();
      if (code === 4) continue; // Interrupted before acquiring the lock.
      this.libc.fclose(file);
      if (code === busy) return null;
      throw Error(`Cannot lock ${path}: ${this.libc.str.strerror(code)} (errno ${code})`);
    }
  }
  withLock(path, action, timeout = 2000) {
    const deadline = performance.now() + timeout;
    for (;;) {
      const release = this.tryLock(path);
      if (release) {
        try { return action(); }
        finally { release(); }
      }
      if (performance.now() >= deadline) throw Error('Timed out locking ' + path);
      if (this.windows) this.kernel.Sleep(10);
      else this.libc.usleep(10000);
    }
  }
  mkdir(path) {
    if (this.windows) {
      // SHCreateDirectoryExW requires an absolute path, including for nested relative saves.
      const absolute = new ArrayBuffer(65536);
      const count = this.kernel.GetFullPathNameW(wide(path), 32768, absolute, null);
      if (!count || count >= 32768) throw Error('Cannot resolve directory ' + path);
      const result = Native.library('shell32.dll').SHCreateDirectoryExW(null, absolute, null);
      if (result === 0) return;
      if (result === 80 || result === 183) {
        const attributes = this.kernel.u32.GetFileAttributesW(absolute);
        if (attributes !== 0xffffffff && (attributes & 16)) return;
      }
      throw Error(`Cannot create ${path} (${result})`);
    } else {
      let prefix = '';
      for (const part of path.split('/')) {
        prefix += part + '/';
        if (!part || this.libc.access(prefix, 0) === 0) continue;
        // Another app can create this directory between access and mkdir.
        if (this.libc.mkdir(prefix, 448) !== 0 && this.libc.access(prefix, 0) !== 0)
          throw Error(`Cannot create ${prefix}`);
      }
    }
  }
  write(path, bytes, executable = false) {
    if (typeof path !== 'string' || !path || path.includes('\0')) throw Error('Invalid file path');
    this.ensureParent(path);
    const pid = this.windows ? this.kernel.GetCurrentProcessId() : this.libc.getpid();
    // O_WRONLY | O_CREAT | O_EXCL, plus close-on-exec (binary and no-inherit on Windows).
    const flags = this.windows ? (1 | 0x100 | 0x400 | 0x8000 | 0x80)
      : ['macos', 'ios'].includes(nicotine.platform) ? (1 | 0x200 | 0x800 | 0x1000000)
      : (1 | 64 | 128 | 0x80000);
    const directory = this.directoryPrefix(path);
    // Keep the staging name short and distinct even if the destination resembles one.
    const prefix = path[directory.length] === '.' ? '_save' : '.save';
    let temporary, descriptor;
    // Exclusive creation also covers workers whose clocks, PID and counters match.
    // Give the new file owner-only permissions before writing its contents.
    do {
      temporary = `${directory}${prefix}-${pid}-${++temporarySequence}.tmp`;
      descriptor = this.windows
        ? this.libc._wopen.variadic(2)(wide(temporary), flags, 0o600)
        : this.libc.open.variadic(2)(temporary, flags, 0o600);
    } while (descriptor < 0 && this.errno() === 17); // EEXIST
    if (descriptor < 0) throw Error(`Cannot write ${path}`);
    let replaced = false;
    try {
      const file = this.windows ? this.libc.ptr._fdopen(descriptor, 'wb') : this.libc.ptr.fdopen(descriptor, 'wb');
      if (Native.isNull(file)) {
        if (this.windows) this.libc._close(descriptor);
        else this.libc.close(descriptor);
        throw Error(`Cannot open output stream for ${path}`);
      }
      let failure;
      try {
        if (Number(this.libc.u64.fwrite(bytes, 1n, BigInt(bytes.byteLength), file)) !== bytes.byteLength)
          failure = this.writeError(path);
      } catch (error) { failure = error; }
      finally {
        // Buffered writes can first fail while closing. Preserve an earlier
        // write error before fclose has an opportunity to replace errno.
        try {
          if (this.libc.fclose(file) !== 0 && !failure) failure = this.writeError(path);
        } catch (error) { failure ??= error; }
      }
      if (failure) throw failure;
      if (!this.windows && this.libc.chmod(temporary, executable ? 493 : 384) !== 0) throw Error(`Cannot set permissions for ${path}`);
      if (this.windows) {
        // Readers and concurrent atomic writers can briefly deny replacement on Windows.
        const deadline = Date.now() + 250;
        while (!(replaced = this.kernel.MoveFileExW(wide(temporary), wide(path), 9))) {
          if (![5, 32].includes(this.kernel.GetLastError()) || Date.now() >= deadline) break;
          this.kernel.Sleep(10);
        }
      } else replaced = this.libc.rename(temporary, path) === 0;
      if (!replaced) throw Error(`Cannot replace ${path}; close any running copy and try again`);
    } finally {
      if (!replaced) {
        if (this.windows) this.libc._wremove(wide(temporary));
        else this.libc.remove(temporary);
      }
    }
  }
  errno() {
    return readErrno(this.libc);
  }
  writeError(path) {
    const code = this.errno();
    return Error(`Cannot finish writing ${path}: ${this.libc.str.strerror(code)} (errno ${code})`);
  }
  writeText(path, text) {
    this.write(path, encodeText(text));
  }
}

export function runtimeBytes() {
  const bytes = File.open(nicotine.executable).bytes();
  if (!nicotine.packaged || executableApplication() === 'com.thingcontrol.launch') return bytes;
  const end = bytes.byteLength;
  if (end < 56) return bytes;
  const magic = String.fromCharCode(...new Uint8Array(bytes, end - 8, 8));
  let size;
  if (magic === 'NICOPK05') {
    const footer = new DataView(bytes, end - 56, 56);
    size = Number(footer.getBigUint64(0, true)) + 56;
    const signature = end - size - 72;
    if (signature >= 0 && String.fromCharCode(...new Uint8Array(bytes,signature,8)) === 'NICSIG01') size += 72;
  } else if (magic === 'NICOPK04') {
    const footer = new DataView(bytes, end - 32, 32);
    size = Number(footer.getBigUint64(0, true)) + Number(footer.getBigUint64(8, true)) + 33;
  } else return bytes; // A bare/signed native engine may use a companion bundle.
  if (size >= bytes.byteLength) throw Error('Invalid runtime bundle');
  return bytes.slice(0, bytes.byteLength - size);
}
