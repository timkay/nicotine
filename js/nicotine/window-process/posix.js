import { File } from '../file.js';

export class PosixWindowProcess {
  constructor(library, nameOffset) {
    this.c = Native.library(library);
    this.nameOffset = nameOffset;
    this.pid = this.c.getpid();
  }
  list(path) {
    const directory = this.c.ptr.opendir(path), names = [];
    if (Native.isNull(directory)) throw Error('Cannot read live-window directory');
    try {
      for (;;) {
        const entry = this.c.ptr.readdir(directory);
        if (Native.isNull(entry)) break;
        const name = Native.pointer(Native.address(entry) + this.nameOffset);
        const length = this.c.u64.strlen(name);
        names.push(this.c.str.memcpy(new ArrayBuffer(Number(length) + 1), name, length + 1n));
      }
    } finally { this.c.closedir(directory); }
    return names;
  }
  remove(path) { this.c.unlink(path); }
  pause(milliseconds) { this.c.usleep(milliseconds * 1000); }
  unknownOrGone(pid) {
    if (this.c.kill(pid, 0) === 0) return undefined;
    const address = nicotine.platform === 'macos' ? this.c.ptr.__error() : this.c.ptr.__errno_location();
    const error = new Int32Array(1);
    this.c.void.memcpy(error.buffer, address, 4n);
    return error[0] === 3 ? null : undefined; // ESRCH; permission errors are inconclusive.
  }
  readText(path) {
    return File.readText(path, Number.MAX_SAFE_INTEGER, {required:true});
  }
}
