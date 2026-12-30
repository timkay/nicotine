import { ConsoleAdapter } from './base.js';
import { checkWindowsChild, checkWindowsPath, directoryPrefix, windowsRoot } from './paths.js';
import { WindowsMetadata } from './win-metadata.js';
import { encodeText } from '../encode-text.js';
import { wide, wideText } from '../text.js';
import { quoteArgument } from '../windows-arguments.js';

export function fileIdentity(data) {
  return [28, 44, 48].map(offset => data.getUint32(offset, true)).join(':');
}

// Keep the attribute change and its reversal on the same file even if
// another name refers to it or the operation removes a hard link.
export function withWritableAttributes(kernel, handle, attributes, path, action) {
  const basic = new ArrayBuffer(40), view = new DataView(basic);
  const setAttributes = value => {
    view.setUint32(32, value || 0x80, true); // FILE_ATTRIBUTE_NORMAL when no other flags remain.
    return kernel.SetFileInformationByHandle(handle, 0, basic, 40);
  };
  if (!setAttributes(attributes & ~1)) throw Error('Cannot clear read-only attribute: ' + path);
  try { return action(); }
  finally {
    if (!setAttributes(attributes)) throw Error('Cannot restore read-only attribute: ' + path);
  }
}

function renameError(from, to, status) {
  const error = Error('Cannot move ' + from + ' to ' + to);
  error.code = status === 17 ? 'EXDEV' : 'RENAME';
  return error;
}

export function spawnWindows(io, mode, program, args) {
  // cmd.exe can treat a forward slash in argv[0] as a switch. The CRT joins
  // argv without quoting, so give it the already escaped arguments.
  const executable = program.replaceAll('/', '\\');
  const strings = [executable, ...args].map(value => wide(quoteArgument(value)));
  const argv = new BigUint64Array([...strings.map(value => Native.address(value)), 0n]);
  // Bypass PATH probing for explicit paths to preserve ENOENT on missing files.
  const spawn = /[\\/]|^[A-Za-z]:/.test(executable) ? io.libc.i64._wspawnv : io.libc.i64._wspawnvp;
  return spawn(mode, wide(executable), argv.buffer);
}

export class WindowsConsoleAdapter extends ConsoleAdapter {
  constructor() {
    super('msvcrt.dll');
    this.windows = true;
    this.kernel = Native.library('kernel32.dll');
    this.details = new WindowsMetadata(this);
  }

  handleError(message, code) {
    // ReadFile and WriteFile report Win32 errors independently of CRT errno.
    const error = Error(message);
    error.win32Code = code;
    return error;
  }

  systemMessage(error, path) {
    const code = error.win32Code;
    // CreateHardLinkW can report ERROR_INVALID_PARAMETER for a file used as a parent.
    if (path !== undefined && (code === 3 || code === 87 || error.errno === 2) && !this.pathIsMissing(path, 3))
      return 'Not a directory';
    if (code === undefined) return super.systemMessage(error);
    const reasons = {
      2: 'No such file or directory', 3: 'No such file or directory',
      5: 'Permission denied', 6: 'Bad file descriptor', 109: 'Broken pipe',
      80: 'File exists', 112: 'No space left on device', 183: 'File exists',
      232: 'Broken pipe', 267: 'Not a directory',
    };
    return reasons[code] ?? 'Windows error ' + code;
  }

  readInto(fd, bytes) {
    if (fd >= 3) return this.libc._read(fd, bytes, bytes.byteLength);
    const actual = new Uint32Array(1);
    if (!this.kernel.ReadFile(this.kernel.ptr.GetStdHandle(-10 - fd), bytes, bytes.byteLength, actual.buffer, null)) {
      const code = this.kernel.GetLastError();
      if (code === 109) return 0; // Closed pipe.
      throw this.handleError('Cannot read input', code);
    }
    return actual[0];
  }

  readConsoleText() {
    const handle = this.kernel.ptr.GetStdHandle(-10);
    const text = new Uint16Array(16384), count = new Uint32Array(1);
    if (!this.kernel.ReadConsoleW(handle, text.buffer, text.length, count.buffer, null))
      throw Error('Cannot read console text');
    return String.fromCharCode(...text.subarray(0, count[0]));
  }

  *consoleUTF8Chunks() {
    let pending = '', readError, lineStart = true;
    try {
      for (let chunk; (chunk = this.readConsoleText());) {
        // Match ReadFile's cooked-console EOF at the start of a line.
        if (lineStart && chunk.startsWith('\x1a')) break;
        lineStart = chunk.endsWith('\n');
        const text = pending + chunk;
        const last = text.charCodeAt(text.length - 1);
        // A high surrogate at the end may pair with the next read.
        const end = last >= 0xd800 && last <= 0xdbff ? text.length - 1 : text.length;
        pending = text.slice(end);
        if (end) yield encodeText(text.slice(0, end));
      }
    } catch (error) { readError = error; }
    if (pending) yield encodeText(pending);
    if (readError) throw readError;
  }

  write(value, fd = 1) {
    if (fd < 3 && typeof value === 'string') {
      const handle = this.kernel.ptr.GetStdHandle(-10 - fd), mode = new Uint32Array(1);
      if (this.kernel.GetConsoleMode(handle, mode.buffer)) {
        // Write Unicode directly to a real terminal, independent of its code
        // page. Redirected streams still receive exact UTF-8 bytes below.
        let offset = 0;
        while (offset < value.length) {
          const text = value.slice(offset, offset + 16384), actual = new Uint32Array(1);
          if (!this.kernel.WriteConsoleW(handle, wide(text), text.length, actual.buffer, null) || !actual[0])
            throw Error('Cannot write console output');
          offset += actual[0];
        }
        return;
      }
    }
    super.write(value, fd);
  }

  writeBytes(fd, bytes) {
    if (fd >= 3) return this.libc._write(fd, bytes, bytes.byteLength);
    const actual = new Uint32Array(1);
    if (!this.kernel.WriteFile(this.kernel.ptr.GetStdHandle(-10 - fd), bytes, bytes.byteLength, actual.buffer, null))
      throw this.handleError('Cannot write output', this.kernel.GetLastError());
    return actual[0];
  }

  open(path) {
    if (!this.dotDirectoriesExist(path)) throw Error(`Cannot open ${path}`);
    const fd = this.libc._wopen.variadic(2)(wide(path), 0x8000, 0);
    if (fd < 0) throw this.libcError(`Cannot open ${path}`);
    return fd;
  }

  openWritableIfPresent(path, {noFollow = false} = {}) {
    if (!this.dotDirectoriesExist(path)) return null;
    const flags = noFollow ? 0x00200000 : 0x80; // OPEN_REPARSE_POINT or NORMAL
    const handle = this.kernel.ptr.CreateFileW(wide(path), 0x40000000, 3, null, 3, flags, null);
    if (Native.address(handle) === 0xffffffffffffffffn) {
      const error = this.kernel.GetLastError();
      if (this.pathIsMissing(path, error)) return null;
      throw this.handleError('Cannot open for writing: ' + path, error);
    }
    const fd = this.libc._open_osfhandle(Native.address(handle), 0x8001); // O_BINARY | O_WRONLY
    if (fd >= 0) return fd;
    this.kernel.CloseHandle(handle);
    throw Error('Cannot open for writing: ' + path);
  }

  pathIsMissing(path, error) {
    if (error === 2) return true; // ERROR_FILE_NOT_FOUND
    if (error !== 3) return false; // ERROR_PATH_NOT_FOUND
    if (path === '') return true;
    // Windows also returns PATH_NOT_FOUND for a regular file in the path's ancestry.
    const resolved = this.absolutePath(path);
    if (resolved === null) return false;
    const absolute = resolved.replaceAll('/', '\\');
    const root = windowsRoot(absolute);
    const trimmed = absolute.replace(/\\+$/, '');
    let end = /[\\/]$/.test(path) ? trimmed.length : trimmed.lastIndexOf('\\');
    while (end >= root.length) {
      let parent;
      try { parent = this.metadata(trimmed.slice(0, end), true, true); }
      catch { return false; }
      if (parent) return parent.directory;
      end = trimmed.lastIndexOf('\\', end - 1);
    }
    return true;
  }

  pathFailure(path, label, status) {
    if (status === 2 || status === 3) {
      const reason = this.pathIsMissing(path, status) ? 'No such file or directory' : 'Not a directory';
      return Error(label + ': ' + reason);
    }
    if (status === 267) return Error(label + ': Not a directory');
    if (status === 5) return Error(label + ': Permission denied');
    if (status === 1921) { // ERROR_CANT_RESOLVE_FILENAME
      const error = Error(label + ': Too many levels of symbolic links');
      error.code = 'ELOOP';
      return error;
    }
    return Error(label + ': Windows error ' + status);
  }

  dotDirectoriesExist(path, label = path, options) {
    checkWindowsPath(path, options);
    // Win32 can remove "." and ".." before checking their directory prefixes.
    for (const match of path.matchAll(/(?:^|[\\/])\.\.?(?=[\\/]|$)/g)) {
      const prefix = path.slice(0, match.index).replace(/[\\/]+$/, '');
      if (!prefix || /^[A-Za-z]:$/.test(prefix)) continue;
      const info = this.metadata(prefix, true, true, label, {onlyMissing: true});
      if (!info) return false;
      if (!info.directory) throw Error(label + ': Not a directory');
    }
    return true;
  }

  absolutePath(path) {
    const buffer = new ArrayBuffer(65536);
    const size = this.kernel.GetFullPathNameW(wide(path), 32768, buffer, null);
    return size > 0 && size < 32768 ? wideText(buffer) : null;
  }

  close(fd) { return this.libc._close(fd); }

  seek(fd, offset, origin = 0) {
    const position = this.libc.i64._lseeki64(fd, BigInt(offset), origin);
    if (position < 0n) throw Error('Cannot seek file');
    return position;
  }

  resize(fd, size) {
    const result = this.libc._chsize_s(fd, BigInt(size));
    if (result) throw Error('Cannot resize file');
  }

  sync(fd) {
    if (this.libc._commit(fd) !== 0) throw this.libcError('Cannot synchronize file');
  }

  setEnvironment(name, value) {
    if (!name || /[=\0]/.test(name) || (value !== null && value.includes('\0'))) throw Error('Invalid environment assignment');
    const result = this.libc._wputenv(wide(name + '=' + (value ?? '')));
    if (result) throw Error('Cannot set environment variable: ' + name);
    // Keep the CRT's PATH in sync for process lookup. Its table cannot store
    // an empty value, so it may also miss a later deletion of that value.
    if (value === '' || value === null) {
      const changed = this.kernel.SetEnvironmentVariableW(wide(name), value === null ? null : wide(''));
      if (!changed && (value !== null || this.kernel.GetLastError() !== 203))
        throw Error('Cannot set environment variable: ' + name);
    }
  }

  errno() {
    const pointer = this.libc.ptr._errno();
    const buffer = new ArrayBuffer(4);
    this.libc.ptr.memcpy(buffer, pointer, 4n);
    return new DataView(buffer).getInt32(0, true);
  }

  rename(from, to) {
    if (!this.kernel.MoveFileExW(wide(from), wide(to), 1))
      throw renameError(from, to, this.kernel.GetLastError());
  }

  renameOverReadOnly(from, to, expectedId) {
    const destination = this.absolutePath(to);
    if (destination === null) throw renameError(from, to, this.kernel.GetLastError());
    const name = wide(destination);
    const record = new ArrayBuffer(20 + name.byteLength), view = new DataView(record);
    view.setUint32(0, 0x41, true); // REPLACE_IF_EXISTS | IGNORE_READONLY_ATTRIBUTE
    view.setUint32(16, name.byteLength - 2, true);
    new Uint8Array(record, 20).set(new Uint8Array(name));

    const access = 0x10000 | 0x80; // DELETE | FILE_READ_ATTRIBUTES
    const flags = 0x02000000 | 0x00200000; // BACKUP_SEMANTICS | OPEN_REPARSE_POINT
    const handle = this.kernel.ptr.CreateFileW(wide(from), access, 7, null, 3, flags, null);
    if (Native.address(handle) === 0xffffffffffffffffn) throw renameError(from, to, this.kernel.GetLastError());
    let status;
    try {
      const info = new ArrayBuffer(52);
      if (!this.kernel.GetFileInformationByHandle(handle, info))
        throw renameError(from, to, this.kernel.GetLastError());
      if (fileIdentity(new DataView(info)) !== expectedId)
        throw Error('Source changed before replacement: ' + from);
      if (this.kernel.SetFileInformationByHandle(handle, 22, record, record.byteLength)) return; // FileRenameInfoEx
      status = this.kernel.GetLastError();
    } finally {
      this.kernel.CloseHandle(handle);
    }
    // On filesystems without FileRenameInfoEx, retain the usual rename and
    // cross-filesystem error handling without changing the destination's flags.
    if ([1, 50, 87].includes(status)) return this.rename(from, to);
    throw renameError(from, to, status);
  }

  mkdir(path, mode = 511) {
    const result = this.libc._wmkdir(wide(path));
    if (result !== 0) throw this.libcError(`Cannot create directory ${path}`);
  }

  chmod(path, mode) {
    const result = this.libc._wchmod(wide(path), mode & 384);
    if (result !== 0) throw Error('Cannot change permissions: ' + path);
  }

  access(path, mode = 0) {
    // Windows has no POSIX execute-access bit; Node treats X_OK as existence.
    if (this.libc._waccess(wide(path), mode & 6) !== 0) throw Error('Cannot access: ' + path);
  }

  link(source, target) {
    const failed = !this.kernel.CreateHardLinkW(wide(target), wide(source), null);
    if (failed) throw this.handleError(`Cannot link ${source} to ${target}`, this.kernel.GetLastError());
  }


  // A Win32 lookup can silently discard a trailing dot or space, including
  // in an ancestor. Never remove the resulting alias. Check before descent
  // as well as at the native removal calls, which other commands share.
  checkRemovalPath(path, allowMissing = false, label = path) {
    if (this.dotDirectoriesExist(path, label, {removing: true})) return true;
    if (allowMissing) return false;
    throw Error('Not found: ' + path);
  }

  rmdir(path, label = 'Cannot remove directory ' + path) {
    this.checkRemovalPath(path);
    if (this.libc._wrmdir(wide(path)) === 0) return;
    const number = this.errno();
    const error = Error(label + ': ' + this.libc.str.strerror(number));
    if (number === 41) error.code = 'ENOTEMPTY';
    throw error;
  }

  unlink(path, label = 'Cannot remove ' + path) {
    this.checkRemovalPath(path);
    if (this.libc._wunlink(wide(path)) === 0) return;
    const number = this.errno();
    throw Error(label + ': ' + this.libc.str.strerror(number));
  }

  removeById(path, expectedId, {ignoreReadOnly = false} = {}) {
    this.checkRemovalPath(path);
    const failure = 'Cannot remove ' + path;
    // DELETE, FILE_READ_ATTRIBUTES, FILE_WRITE_ATTRIBUTES. Open the directory
    // entry itself so removal never follows a final symlink or junction.
    const access = 0x10000 | 0x80 | (ignoreReadOnly ? 0x100 : 0);
    const flags = 0x02000000 | 0x00200000; // BACKUP_SEMANTICS | OPEN_REPARSE_POINT
    const handle = this.kernel.ptr.CreateFileW(wide(path), access, 7, null, 3, flags, null);
    if (Native.address(handle) === 0xffffffffffffffffn) throw Error(failure);
    try {
      const info = new ArrayBuffer(52), data = new DataView(info);
      if (!this.kernel.GetFileInformationByHandle(handle, info)) throw Error(failure);
      if (fileIdentity(data) !== expectedId) throw Error('Path changed while removing: ' + path);

      // FileDispositionInfoEx: DELETE | FORCE_IMAGE_SECTION_CHECK, optionally
      // IGNORE_READONLY_ATTRIBUTE for forced removal of a read-only file.
      const disposition = Uint32Array.of(ignoreReadOnly ? 0x15 : 0x05);
      if (this.kernel.SetFileInformationByHandle(handle, 21, disposition.buffer, 4)) return;
      if (![1, 50, 87].includes(this.kernel.GetLastError())) throw Error(failure);

      // Some filesystems support only the older disposition call. Change the
      // attribute through this handle and restore it before closing, even if
      // removal succeeded, since another hard link may still name the file.
      const attributes = data.getUint32(0, true);
      const remove = () => {
        const deleteFile = Uint8Array.of(1);
        if (!this.kernel.SetFileInformationByHandle(handle, 4, deleteFile.buffer, 1)) throw Error(failure);
      };
      if (ignoreReadOnly && (attributes & 1))
        withWritableAttributes(this.kernel, handle, attributes, path, remove);
      else remove();
    } finally {
      this.kernel.CloseHandle(handle);
    }
  }

  exists(path) { return this.libc._waccess(wide(path), 0) === 0; }

  cwd() {
    const buffer = new ArrayBuffer(65536);
    const result = this.libc.ptr._wgetcwd(buffer, 32768);
    if (Native.isNull(result)) throw Error('Cannot determine current directory');
    return wideText(buffer);
  }

  executable(path) {
    if (this.isDirectory(path)) return false;
    return this.exists(path) && /\.(exe|com|bat|cmd)$/i.test(path);
  }

  environment(name) {
    const buffer = new ArrayBuffer(65536);
    this.kernel.SetLastError(0);
    const length = this.kernel.GetEnvironmentVariableW(wide(name), buffer, 32768);
    if (length === 0) return this.kernel.GetLastError() === 203 ? null : '';
    return length < 32768 ? wideText(buffer) : null;
  }

  touch(path, noCreate = false) {
    const failure = 'Cannot set modification time: ' + path;
    if (!this.dotDirectoriesExist(path)) {
      if (noCreate) return;
      throw Error(failure);
    }
    const filename = wide(path);
    // FILE_WRITE_ATTRIBUTES permits timestamp changes without data access.
    // FILE_FLAG_BACKUP_SEMANTICS also lets CreateFileW open directories.
    const open = disposition => this.kernel.ptr.CreateFileW(filename, 0x100, 7, null, disposition, 0x02000000, null);
    let handle = open(3); // OPEN_EXISTING
    if (Native.address(handle) === 0xffffffffffffffffn) {
      const error = this.kernel.GetLastError();
      if (noCreate) {
        if (this.pathIsMissing(path, error)) return;
        throw Error(failure);
      }
      if (error !== 2 && error !== 3) throw Error(failure);
      handle = open(4); // OPEN_ALWAYS, including when another process just created the file.
      if (Native.address(handle) === 0xffffffffffffffffn) throw Error(failure);
    }
    try {
      const now = new ArrayBuffer(8);
      this.kernel.void.GetSystemTimeAsFileTime(now);
      if (!this.kernel.SetFileTime(handle, null, now, now)) throw Error(failure);
    } finally {
      this.kernel.CloseHandle(handle);
    }
  }

  isDirectory(path) {
    const attributes = this.kernel.u32.GetFileAttributesW(wide(path));
    return attributes !== 0xffffffff && Boolean(attributes & 16);
  }

  directoryCaseSensitive(path) {
    const handle = this.kernel.ptr.CreateFileW(wide(path), 0, 7, null, 3, 0x02000000, null);
    if (Native.address(handle) === 0xffffffffffffffffn) return false;
    try {
      const flags = new Uint32Array(1);
      // FileCaseSensitiveInfo reports the NTFS directory's lookup policy.
      return Boolean(this.kernel.GetFileInformationByHandleEx(handle, 23, flags.buffer, 4) && (flags[0] & 1));
    } finally { this.kernel.CloseHandle(handle); }
  }

  metadata(path, follow = true, typeOnly = false, label = path, options) {
    // BY_HANDLE_FILE_INFORMATION identifies hard links as well as names.
    const flags = 0x02000000 | (follow ? 0 : 0x00200000);
    const handle = this.kernel.ptr.CreateFileW(wide(path), 0, 7, null, 3, flags, null);
    if (Native.address(handle) === 0xffffffffffffffffn) {
      const error = this.kernel.GetLastError();
      if (options?.required) throw this.pathFailure(path, label, error);
      if (error === 2 || error === 3) {
        if (options?.onlyMissing && !this.pathIsMissing(path, error))
          throw Error(label + ': Not a directory');
        return null;
      }
      if (options?.onlyMissing) throw this.pathFailure(path, label, error);
      throw Error('Cannot inspect ' + label);
    }
    const buffer = new ArrayBuffer(52), data = new DataView(buffer);
    const standard = new ArrayBuffer(24);
    const basic = new ArrayBuffer(40);
    try {
      if (!this.kernel.GetFileInformationByHandle(handle, buffer)) throw Error('Cannot inspect ' + path);
      // FILE_STANDARD_INFO supplies allocated bytes, including sparse files.
      if (!this.kernel.GetFileInformationByHandleEx(handle, 1, standard, 24)) throw Error('Cannot inspect allocation: ' + path);
      if (!this.kernel.GetFileInformationByHandleEx(handle, 0, basic, 40)) throw Error('Cannot inspect timestamps: ' + path);
    } finally { this.kernel.CloseHandle(handle); }
    const attributes = data.getUint32(0, true);
    const type = {attributes, directory: Boolean(attributes & 16), regular: !(attributes & 16),
      symlink: Boolean(attributes & 0x400)};
    if (typeOnly) return type;
    const times = new DataView(basic);
    const timestamp = offset => (times.getBigInt64(offset, true) - 116444736000000000n) * 100n;
    return {...type, links: data.getUint32(40, true), inode: (BigInt(data.getUint32(44, true)) << 32n) | BigInt(data.getUint32(48, true)),
      atimeNs: timestamp(8), mtimeNs: timestamp(16), ctimeNs: timestamp(24),
      size: (BigInt(data.getUint32(32, true)) << 32n) | BigInt(data.getUint32(36, true)),
      allocated: new DataView(standard).getBigInt64(0, true), device: String(data.getUint32(28, true)),
      id: fileIdentity(data)};
  }

  environments() {
    const entries = [];
    const block = this.kernel.ptr.GetEnvironmentStringsW();
    if (Native.isNull(block)) throw Error('Cannot read environment');
    try {
      let address = Native.address(block);
      for (;;) {
        const pointer = Native.pointer(address);
        const length = Number(this.libc.u64.wcslen(pointer));
        if (!length) break;
        const bytes = new ArrayBuffer(length * 2);
        this.libc.ptr.memcpy(bytes, pointer, BigInt(bytes.byteLength));
        const entry = wideText(bytes);
        if (!entry.startsWith('=')) entries.push(entry); // Private drive cwd entries.
        address += BigInt((length + 1) * 2);
      }
    } finally { this.kernel.FreeEnvironmentStringsW(block); }
    return entries;
  }

  list(path) {
    const names = [];
    const data = new ArrayBuffer(592);
    const handle = this.kernel.ptr.FindFirstFileW(wide(directoryPrefix(path, true) + '*'), data);
    if (Native.address(handle) === 0xffffffffffffffffn) throw Error(`Cannot list ${path}`);
    try {
      do {
        const name = wideText(data.slice(44, 564));
        checkWindowsChild(path, name);
        names.push(name);
      } while (this.kernel.FindNextFileW(handle, data));
      const status = this.kernel.GetLastError();
      if (status !== 18) throw this.pathFailure(path, 'Cannot finish listing ' + path, status); // ERROR_NO_MORE_FILES
    } finally { this.kernel.FindClose(handle); }
    return names;
  }

  realpath(path, label = path) {
    const result = this.realpathForLookup(path, label);
    return result.startsWith('\\\\?\\UNC\\') ? '\\\\' + result.slice(8) : result.replace(/^\\\\\?\\/, '');
  }

  realpathForLookup(path, label = path) {
    if (!this.dotDirectoriesExist(path, label)) throw Error(label + ': No such file or directory');
    const handle = this.kernel.ptr.CreateFileW(wide(path), 0, 7, null, 3, 0x02000000, null);
    if (Native.address(handle) === 0xffffffffffffffffn) {
      throw this.pathFailure(path, label, this.kernel.GetLastError());
    }
    try {
      const size = this.kernel.u32.GetFinalPathNameByHandleW(handle, null, 0, 0);
      if (!size) throw Error('Cannot resolve path: ' + label);
      const buffer = new ArrayBuffer((size + 1) * 2);
      const length = this.kernel.u32.GetFinalPathNameByHandleW(handle, buffer, size + 1, 0);
      if (!length || length > size) throw Error('Cannot resolve path: ' + label);
      // Reopening a stripped name can select a different file.
      return wideText(buffer);
    } finally { this.kernel.CloseHandle(handle); }
  }

  symlink(target, path, directory = false) {
    // ALLOW_UNPRIVILEGED_CREATE works when Windows Developer Mode is enabled.
    // Older Windows rejects that flag; retry with the privilege-based call.
    const kind = directory ? 1 : 0;
    if (this.kernel.u8.CreateSymbolicLinkW(wide(path), wide(target), kind | 2)) return;
    if (this.kernel.GetLastError() === 87 && this.kernel.u8.CreateSymbolicLinkW(wide(path), wide(target), kind)) return;
    const error = this.kernel.GetLastError();
    if (error === 1314) throw Error('Cannot create symbolic link (Windows requires Developer Mode or link privileges): ' + path);
    throw this.handleError('Cannot create symbolic link: ' + path, error);
  }

  execute(program, args) {
    const status = Number(spawnWindows(this, 0, program, args));
    if (status < 0) {
      const error = this.errno();
      try { this.error('Cannot execute ' + program); }
      catch { /* Preserve the launch status when stderr is unavailable. */ }
      return error === 2 ? 127 : 126;
    }
    return status;
  }

  create(path, append = false, mode = 438, truncate = true, exclusive = false) {
    if (!this.dotDirectoriesExist(path)) throw Error(`Cannot write ${path}`);
    const flags = 0x8000 | 0x100 | 1 | (exclusive ? 0x400 : 0) | (append ? 8 : truncate ? 0x200 : 0);
    const fd = this.libc._wopen.variadic(2)(wide(path), flags, mode);
    if (fd < 0) throw this.libcError(`Cannot write ${path}`);
    return fd;
  }

  sleepMicroseconds(duration) { this.kernel.void.Sleep(Math.ceil(duration / 1000)); }

  umask(value) { return this.libc._umask(value); }

  inputIsTerminal() {
    const mode = new Uint32Array(1);
    return Boolean(this.kernel.GetConsoleMode(this.kernel.ptr.GetStdHandle(-10), mode.buffer));
  }

  terminalName() { return this.inputIsTerminal() ? 'CONIN$' : null; }

  enableANSI() {
    const handle = this.kernel.ptr.GetStdHandle(-11), mode = new Uint32Array(1);
    if (this.kernel.GetConsoleMode(handle, mode.buffer) && !this.kernel.SetConsoleMode(handle, mode[0] | 5))
      throw Error('Cannot enable console redraw');
  }

}

export { WindowsConsoleAdapter as Adapter };
