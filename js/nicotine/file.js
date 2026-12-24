import { readErrno } from './errno.js';
import { applicationDirectory } from './application-context.js';
import { utf8, wide } from './text.js';
import { moduleFilename } from '../module-path.js';
import { withCleanup } from '../with-cleanup.js';

const windows = nicotine.platform === 'windows';
// Keep every FILE operation in one CRT; legacy msvcrt lacks _ftelli64.
const libc = Native.library(windows ? 'ucrtbase.dll' : (nicotine.platform === 'macos' || nicotine.platform === 'ios') ? '/usr/lib/libSystem.B.dylib' : nicotine.platform === 'android' ? 'libc.so' : 'libc.so.6');

function assetPath(owner, path, bundled) {
  const separator = windows ? Math.max(owner.lastIndexOf('/'), owner.lastIndexOf('\\')) : owner.lastIndexOf('/');
  const filename = owner.slice(0, separator + 1) + path;
  // On disk the OS resolves ".." through symlinks. Bundle keys use normalized paths.
  if (!bundled) return filename;

  const parts = [];
  for (const part of (windows ? filename.replaceAll('\\', '/') : filename).split('/')) {
    if (part === '.' || !part) continue;
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}
function relative(path) {
  const entry = nicotine.packaged ? applicationDirectory().entry : nicotine.entry;
  return assetPath(entry, path, nicotine.packaged);
}
function withFile(path, read, missing) {
  if (typeof path !== 'string' || !path || path.includes('\0')) throw new Error('Invalid file path');
  const file = windows ? libc.ptr._wfopen(wide(path), wide('rb')) : libc.ptr.fopen(path, 'rb');
  if (Native.isNull(file)) {
    const code = readErrno(libc);
    if (missing !== undefined && code === 2) return missing; // ENOENT
    const error = new Error(`Cannot read ${path}: ${libc.str.strerror(code)} (errno ${code})`);
    error.errno = code;
    throw error;
  }
  return withCleanup(() => read(file), () => {
    if (libc.fclose(file) !== 0) throw new Error(`Cannot close ${path}`);
  });
}
function readDisk(path, maximum) {
  return withFile(path, file => {
    const seek = (position, origin) => windows ? libc._fseeki64(file, BigInt(position), origin) : libc.fseek(file, BigInt(position), origin);
    if (seek(0, 2)) throw new Error(`Cannot seek ${path}`);
    const size = Number(windows ? libc.i64._ftelli64(file) : libc.i64.ftell(file));
    if (!Number.isSafeInteger(size) || size < 0 || size > maximum) throw new Error(`Invalid or oversized file: ${path}`);
    if (seek(0, 0)) throw new Error(`Cannot seek ${path}`);
    const buffer = new ArrayBuffer(size);
    if (Number(libc.u64.fread(buffer, 1n, BigInt(size), file)) !== size) throw new Error(`Incomplete read: ${path}`);
    return buffer;
  });
}
// Paths in new File() are relative to the app entry, in its bundle or source tree.
// File.open() explicitly reads a normal OS file. Neither method executes content.
export class File {
  constructor(path, {disk = false, bundled = false, runtime = false} = {}) {
    this.path = path; this.disk = disk; this.bundled = bundled; this.runtime = runtime;
  }
  static runtime(path) { return new File(path, {runtime: true}); }
  static open(path) { return new File(path, {disk: true}); }
  static bundled(path) { return new File(path, {bundled: true}); }
  static fromModule(meta, path) {
    const bundled = nicotine.packaged && !meta.filename;
    const filename = assetPath(moduleFilename(meta), path, bundled);
    return bundled ? File.bundled(filename) : File.open(filename);
  }
  // Optional settings and system text can include procfs files or streams whose
  // reported size is zero. Read bounded bytes before decoding, so neither NULs
  // nor UTF-8 sequences crossing a native read boundary lose data.
  static readText(path, maximum = 16 * 1048576, {required = false} = {}) {
    if (!Number.isSafeInteger(maximum) || maximum < 0) throw Error('Invalid file size limit');
    return withFile(path, file => {
      const chunks = [];
      let size = 0;
      for (;;) {
        const buffer = new ArrayBuffer(Math.min(size ? 65536 : 4096, maximum - size + 1));
        const length = Number(libc.u64.fread(buffer, 1n, BigInt(buffer.byteLength), file));
        if (libc.ferror(file)) throw Error(`Cannot read ${path}`);
        size += length;
        if (size > maximum) throw Error(`Oversized text file: ${path}`);
        const chunk = new Uint8Array(buffer, 0, length);
        // With one-byte items, a short fread without an error has reached EOF.
        if (!chunks.length && length < buffer.byteLength) return utf8(chunk);
        chunks.push(chunk);
        if (length < buffer.byteLength) break;
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      return utf8(bytes.buffer);
    }, required ? undefined : '');
  }
  static directory() { return applicationDirectory(); }
  bytes(maximum = 128 * 1048576) {
    if (this.runtime) {
      const data = nicotine.runtimeFile(this.path);
      if (data.byteLength > maximum) throw new Error(`Oversized runtime file: ${this.path}`);
      return data;
    }
    if (this.disk) return readDisk(this.path, maximum);
    const path = this.bundled ? this.path : relative(this.path);
    if (!nicotine.packaged) return readDisk(path, maximum);
    const bytes = nicotine.file(path);
    if (bytes.byteLength > maximum) throw Error(`Oversized bundled file: ${path}`);
    return bytes;
  }
  text() { return utf8(this.bytes(16 * 1048576)); }
  static icon() {
    const store = applicationDirectory();
    if (nicotine.packaged) {
      const item = store.files[store.icon];
      if (!item) throw new Error('Bundle has no icon');
      return File.bundled(store.icon).bytes(4 * 1048576);
    }
    if (store.icon) return new File(store.icon).bytes(4 * 1048576);
    try { return new File('./icon.png').bytes(4 * 1048576); }
    catch (_) { return File.fromModule(import.meta, './assets/nicotine.png').bytes(4 * 1048576); }
  }
}
