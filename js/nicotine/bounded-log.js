import { Storage } from './storage.js';
import { encodeText } from './encode-text.js';
import { wide } from './text.js';
import { File } from './file.js';

// Logging runs on the same thread as sockets and input. Append only the new
// summary instead of reading, encoding and rewriting the entire history.
export class BoundedLog {
  constructor(path, maximum = 128000) {
    this.maximum = maximum;
    this.path = path;
    this.storage = new Storage();
    this.libc = this.storage.libc;
    this.lockPath = path + '.lock';
  }
  read() {
    return this.storage.withLock(this.lockPath, () =>
      File.readText(this.path + '.previous', this.maximum) + File.readText(this.path, this.maximum));
  }
  clear() {
    this.storage.withLock(this.lockPath, () => {
      this.storage.write(this.path + '.previous', new ArrayBuffer(0));
      this.storage.write(this.path, new ArrayBuffer(0));
    });
  }
  append(entry) {
    const bytes = encodeText(JSON.stringify(entry) + '\n');
    if (bytes.byteLength > Math.min(this.maximum, 20000)) throw Error('Log entry exceeds limit');
    this.appendBytes(bytes);
  }
  appendBytes(bytes) {
    if (bytes.byteLength > this.maximum) throw Error('Log entry exceeds limit');
    this.storage.withLock(this.lockPath, () => this.appendLocked(bytes), 50);
  }
  appendLocked(bytes) {
    const c = this.libc, windows = this.storage.windows;
    const previous = this.path + '.previous';
    let tail;
    const file = windows ? c.ptr._wfopen(wide(this.path), wide('r+b')) : c.ptr.fopen(this.path, 'r+b');
    if (!Native.isNull(file)) {
      try {
        if (c.fseek(file, windows ? 0 : 0n, 2) !== 0) throw Error('Cannot seek log');
        const size = Number(windows ? c.ftell(file) : c.i64.ftell(file));
        if (size < 0) throw Error('Cannot measure log');
        if (size + bytes.byteLength <= this.maximum) {
          if (Number(c.u64.fwrite(bytes, 1n, BigInt(bytes.byteLength), file)) !== bytes.byteLength)
            throw Error('Cannot append log');
          return;
        }
        // An existing unbounded viewer log can be large. Keep its most recent
        // bytes without copying the entire file into memory or into .previous.
        if (size > this.maximum) {
          if (c.fseek(file, windows ? -this.maximum : -BigInt(this.maximum), 2) !== 0)
            throw Error('Cannot seek log tail');
          tail = new ArrayBuffer(this.maximum);
          if (Number(c.u64.fread(tail, 1n, BigInt(this.maximum), file)) !== this.maximum)
            throw Error('Cannot read log tail');
        }
      } finally { if (c.fclose(file) !== 0) throw Error('Cannot finish log'); }
      if (tail) this.storage.write(previous, tail);
      else {
        const moved = windows
          ? this.storage.kernel.MoveFileExW(wide(this.path), wide(previous), 1)
          : this.libc.rename(this.path, previous) === 0;
        if (!moved) throw Error('Cannot rotate log');
      }
    } else if ((windows ? c._waccess(wide(this.path), 0) : c.access(this.path, 0)) === 0) {
      throw Error('Cannot open log for appending');
    }
    this.storage.write(this.path, bytes); // Create a private file after rotation or on first use.
  }
}
