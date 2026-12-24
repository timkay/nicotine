import {nativeArguments} from '../process.js';
import {utf8} from '../text.js';
import {clipboardBytes, TEXT_LIMIT} from './text.js';

// Hyprland's data-control protocol lets wl-paste read the selection while the
// separate Qt viewer is focused. Never pass clipboard contents through argv.
export class WaylandText {
  constructor() {
    this.glib = Native.library('libglib-2.0.so.0');
    this.libc = Native.library('libc.so.6');
    this.tickCallback = Native.callback.i32(null, () => {
      try { this.tick(); }
      catch (_) { this.finish(Error('Cannot read the Wayland clipboard')); }
      return this.job ? 1 : 0;
    });
  }
  read(callback) {
    if (this.closed || this.job) { callback(null, null); return; }
    const argv = nativeArguments(['wl-paste', '--no-newline', '--type', 'text']);
    const pid = new Int32Array(1), output = new Int32Array(1);
    if (!this.glib.g_spawn_async_with_pipes(null, argv.pointers.buffer, null, 2 | 4 | 16,
        undefined, null, pid.buffer, null, output.buffer, null, null)) {
      callback(Error('Install wl-clipboard to share text on Hyprland'), null);
      return;
    }
    this.job = {pid:pid[0], fd:output[0], callback, chunks:[], length:0,
      deadline:Date.now() + 2000, exited:false, eof:false};
    const flags = this.libc.fcntl.variadic(2)(output[0], 3, 0);
    if (flags < 0 || this.libc.fcntl.variadic(2)(output[0], 4, flags | 2048) < 0) {
      this.finish(Error('Cannot read the Wayland clipboard')); return;
    }
    this.timer = this.glib.g_timeout_add(20, this.tickCallback, null);
    if (!this.timer) this.finish(Error('Cannot schedule a clipboard read'));
  }
  tick() {
    const job = this.job;
    if (!job) return;
    if (Date.now() >= job.deadline) { this.finish(Error('Wayland clipboard read timed out')); return; }
    for (let index = 0; index < 16 && !job.eof; index++) {
      const bytes = new Uint8Array(16384);
      const count = Number(this.libc.i64.read(job.fd, bytes.buffer, BigInt(bytes.length)));
      if (count < 0) {
        const code = new Int32Array(1);
        this.libc.ptr.memcpy(code.buffer, this.libc.ptr.__errno_location(), 4n);
        if ([4, 11].includes(code[0])) break;
        this.finish(Error('Cannot read the Wayland clipboard')); return;
      }
      if (!count) { job.eof = true; break; }
      job.length += count;
      if (job.length > TEXT_LIMIT) { this.finish(Error('Clipboard text exceeds one MiB')); return; }
      job.chunks.push(bytes.slice(0, count));
    }
    if (!job.exited) {
      const status = new Int32Array(1);
      const result = this.libc.waitpid(job.pid, status.buffer, 1);
      if (result < 0) { this.finish(Error('Cannot wait for clipboard reader')); return; }
      if (result === job.pid) { job.exited = true; job.status = status[0]; }
    }
    // Drain the pipe completely even when the child exits before its last chunk.
    if (!job.exited || !job.eof) return;
    if (job.status === 256) { this.finish(null, null); return; } // No matching text offer.
    if (job.status !== 0) { this.finish(Error('Wayland clipboard reader failed')); return; }
    const bytes = new Uint8Array(job.length);
    let at = 0;
    for (const chunk of job.chunks) { bytes.set(chunk, at); at += chunk.length; }
    try {
      const text = utf8(bytes.buffer);
      clipboardBytes(text);
      this.finish(null, text);
    } catch (_) { this.finish(Error('Unsupported Wayland clipboard text')); }
  }
  finish(error, text = null) {
    const job = this.job;
    if (!job) return;
    this.job = null;
    if (this.timer) { this.glib.g_source_remove(this.timer); this.timer = 0; }
    if (!job.exited) {
      this.libc.kill(job.pid, 9);
      this.libc.waitpid(job.pid, new Int32Array(1).buffer, 0);
    }
    this.libc.close(job.fd);
    this.glib.void.g_spawn_close_pid(job.pid);
    if (!this.closed) job.callback(error, text);
  }
  close() { this.closed = true; this.finish(null); }
}
