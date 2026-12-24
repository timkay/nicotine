import { PosixWindowProcess } from './posix.js';
import { utf8 } from '../text.js';
import { launchMetadata } from './metadata.js';

export class WindowProcess extends PosixWindowProcess {
  constructor() { super('/usr/lib/libSystem.B.dylib', 21n); }
  startTime(pid) {
    // PROC_PIDTBSDINFO / proc_bsdinfo: start timeval uses two uint64 fields.
    const bytes = new ArrayBuffer(136);
    if (Native.library('/usr/lib/libproc.dylib').proc_pidinfo(pid, 3, 0n, bytes, 136) !== 136) {
      // proc_pidinfo omits unreaped zombies on current macOS. kill(pid, 0)
      // still succeeds for zombies, so consult KERN_PROC_PID before treating
      // an unreadable process as potentially alive. extern_proc.p_stat is
      // byte 36 in the 64-bit Darwin kinfo_proc layout.
      const mib = new Int32Array([1, 14, 1, pid]);
      const size = new BigUint64Array(1);
      if (this.c.sysctl(mib.buffer, 4, null, size.buffer, null, 0n) === 0 && size[0] > 36n) {
        const info = new ArrayBuffer(Number(size[0]));
        if (this.c.sysctl(mib.buffer, 4, info, size.buffer, null, 0n) === 0 &&
            size[0] > 36n && new Uint8Array(info)[36] === 5) return null;
      }
      return this.unknownOrGone(pid);
    }
    const fields = new DataView(bytes);
    if (fields.getUint32(4, true) === 5) return null; // SZOMB
    return `${fields.getBigUint64(120, true)}:${fields.getBigUint64(128, true)}`;
  }
  pids() {
    const proc = Native.library('/usr/lib/libproc.dylib');
    const needed = proc.proc_listpids(1, 0, null, 0);
    if (needed <= 0) return [];
    const ids = new Int32Array(Math.ceil(needed / 4) + 1024);
    const size = proc.proc_listpids(1, 0, ids.buffer, ids.byteLength);
    return size > 0 ? [...ids.subarray(0, size / 4)].filter(pid => pid > 0) : [];
  }
  launchMetadata(pid) {
    const info = new ArrayBuffer(136);
    if (Native.library('/usr/lib/libproc.dylib').proc_pidinfo(pid, 3, 0n, info, 136) !== 136 || new DataView(info).getUint32(20, true) !== this.c.geteuid()) return null;
    const buffer = new ArrayBuffer(1048576), size = new BigUint64Array([BigInt(buffer.byteLength)]);
    if (this.c.sysctl(new Int32Array([1, 49, pid]).buffer, 3, buffer, size.buffer, null, 0n)) return null;
    const bytes = new Uint8Array(buffer, 0, Number(size[0])), count = new DataView(buffer).getInt32(0, true);
    if (count <= 0 || count > bytes.length) return null;
    let offset = bytes.indexOf(0, 4);
    if (offset < 0) return null;
    const executable = utf8(buffer.slice(4, offset));
    while (offset < bytes.length && bytes[offset] === 0) offset++;
    const args = [];
    for (let i = 0; i < count; i++) {
      const end = bytes.indexOf(0, offset);
      if (end < 0) return null;
      args.push(utf8(buffer.slice(offset, end))); offset = end + 1;
    }
    return launchMetadata(utf8(buffer.slice(offset, Number(size[0]))).split('\0'), executable, args);
  }
  terminate(pid, startTime, force = false) {
    if (pid <= 1 || pid === this.pid) throw Error('Cannot stop this process');
    // Darwin has no pidfd equivalent: recheck immediately before signaling.
    if (this.startTime(pid) === startTime && this.c.kill(pid, force ? 9 : 15)) throw Error('Cannot stop older app');
  }
}
