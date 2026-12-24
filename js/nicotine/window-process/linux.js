import { PosixWindowProcess } from './posix.js';
import { utf8 } from '../text.js';
import { launchMetadata } from './metadata.js';

export class WindowProcess extends PosixWindowProcess {
  constructor() {
    super('libc.so.6', 19n);
    this.boot = this.readText('/proc/sys/kernel/random/boot_id').trim();
  }
  startTime(pid) {
    try {
      const text = this.readText(`/proc/${pid}/stat`);
      // comm can contain spaces and parentheses; fields after its final ')' start
      // at field 3. Field 22 is start time in ticks since this boot.
      const fields = text.slice(text.lastIndexOf(')') + 2).trim().split(/\s+/);
      if (fields[0] === 'Z' || fields[0] === 'X') return null;
      return /^\d+$/.test(fields[19]) ? `${this.boot}:${fields[19]}` : undefined;
    } catch (_) { return this.unknownOrGone(pid); }
  }
  pids() { return this.list('/proc').filter(name => /^\d+$/.test(name)).map(Number); }
  bytes(path) {
    const file = this.c.ptr.fopen(path, 'rb');
    if (Native.isNull(file)) return null;
    try {
      const buffer = new ArrayBuffer(1048577), length = Number(this.c.u64.fread(buffer, 1n, BigInt(buffer.byteLength), file));
      return !this.c.ferror(file) && length < buffer.byteLength ? buffer.slice(0, length) : null;
    } finally { this.c.fclose(file); }
  }
  launchMetadata(pid) {
    const user = this.readText(`/proc/${pid}/status`).match(/^Uid:\s+\d+\s+(\d+)/m);
    if (!user || Number(user[1]) !== this.c.geteuid()) return null;
    const environment = this.bytes(`/proc/${pid}/environ`), command = this.bytes(`/proc/${pid}/cmdline`);
    if (!environment || !command) return null;
    const buffer = new ArrayBuffer(4096), length = Number(this.c.i64.readlink(`/proc/${pid}/exe`, buffer, 4096n));
    if (length <= 0 || length >= 4096) return null;
    const args = utf8(command).split('\0');
    if (args.at(-1) === '') args.pop(); // Keep empty arguments; remove only the terminator.
    return launchMetadata(utf8(environment).split('\0'), utf8(buffer.slice(0, length)), args);
  }
  terminate(pid, startTime, force = false) {
    if (pid <= 1 || pid === this.pid) throw Error('Cannot stop this process');
    const fd = this.c.pidfd_open(pid, 0);
    if (fd < 0) { if (this.startTime(pid) !== startTime) return; throw Error('Cannot open process handle'); }
    try {
      if (this.startTime(pid) !== startTime) return;
      if (this.c.pidfd_send_signal(fd, force ? 9 : 15, null, 0)) throw Error('Cannot stop older app');
    } finally { this.c.close(fd); }
  }
}
