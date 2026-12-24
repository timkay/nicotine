import {Storage} from './storage.js';
import {File} from './file.js';
import {nativeArguments} from './process.js';
import {utf8} from './text.js';
import {visibleFrame} from './window-visibility.js';

// Standard Wayland cannot read or set global positions. Hyprland's IPC can.
// Keep compositor coordinates separate from GTK's client-size preferences.
export class HyprlandPosition {
  constructor(app) {
    this.storage = new Storage();
    if (app.windowCapabilities.restorePosition || !this.storage.environment('HYPRLAND_INSTANCE_SIGNATURE')) return;
    this.c = this.storage.libc;
    this.g = Native.library('libglib-2.0.so.0');
    this.owner = this.c.getpid();
    this.app = app;
    app.ensureWindowVisible = () => { this.recover = true; this.next = 0; };
    this.path = `${this.storage.userDirectory()}/windows/${encodeURIComponent(app.id)}/hyprland-position.json`;
    try {
      const saved = JSON.parse(File.open(this.path).text());
      if (Array.isArray(saved) && saved.length === 2 && saved.every(n => Number.isInteger(n) && Math.abs(n) < 100000)) this.saved = saved;
    } catch (_) {}
    this.timer = this.g.g_timeout_add(250, Native.callback.i32(null, () => {
      try { this.tick(); } catch (error) { console.error('Window position:', error.message); }
      return 1;
    }), null);
  }

  start(args, kind = 'clients') {
    const argv = nativeArguments(['timeout', '--signal=KILL', '2s', 'hyprctl', ...args]);
    const pid = new Int32Array(1), output = new Int32Array(1);
    if (!this.g.g_spawn_async_with_pipes(null, argv.pointers.buffer, null, 2 | 4 | 16,
        undefined, null, pid.buffer, null, output.buffer, null, null)) return;
    this.c.fcntl.variadic(2)(output[0], 4, 2048); // nonblocking pipe
    this.job = {pid:pid[0], fd:output[0], chunks:[], length:0, kind};
  }

  tick() {
    const job = this.job;
    if (!job) {
      if (Date.now() >= (this.next || 0)) this.start(['-j', 'clients']);
      return;
    }
    const buffer = new Uint8Array(16384);
    for (let i = 0; i < 64; i++) {
      const count = Number(this.c.i64.read(job.fd, buffer.buffer, BigInt(buffer.length)));
      if (count <= 0) break;
      job.chunks.push(buffer.slice(0, count)); job.length += count;
      if (job.length > 2097152) { this.release(true); return; }
    }
    const status = new Int32Array(1);
    if (!this.c.waitpid(job.pid, status.buffer, 1)) return;
    this.release(false);
    this.next = Date.now() + 750;
    if (status[0] !== 0 || job.kind === 'move') return;
    const bytes = new Uint8Array(job.length); let offset = 0;
    for (const chunk of job.chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    const result = JSON.parse(utf8(bytes.buffer));
    if (job.kind === 'monitors') { this.restore(result); return; }
    const window = result.find(w => w.pid === this.owner && w.mapped && !w.hidden);
    if (!window || !window.floating || window.fullscreen) return;
    if (!this.restored || this.recover) {
      this.window = window;
      this.start(['-j', 'monitors'], 'monitors');
      return;
    }
    const position = window.at;
    if (!Array.isArray(position) || position.length !== 2 || !position.every(Number.isInteger)) return;
    if (!this.saved || position.some((n, i) => n !== this.saved[i])) {
      this.storage.writeText(this.path, JSON.stringify(position) + '\n');
      this.saved = position;
    }
  }

  restore(monitors) {
    const active = monitors.filter(m => !m.disabled);
    if (!active.length) return;
    const screens = active.map(m => {
      const rotated = m.transform % 2 === 1;
      return [m.x, m.y, (rotated ? m.height : m.width) / m.scale,
        (rotated ? m.width : m.height) / m.scale];
    });
    const window = this.window;
    const position = !this.restored && this.saved ? this.saved : window.at;
    const frame = visibleFrame([...position, ...window.size], screens,
      screens[Math.max(0, active.findIndex(m => m.focused))]);
    this.restored = true;
    this.recover = false;
    if (frame[0] !== window.at[0] || frame[1] !== window.at[1]) {
      this.start(['dispatch', `hl.dsp.window.move({window="address:${window.address}",x=${Math.round(frame[0])},y=${Math.round(frame[1])}})`], 'move');
    }
  }

  release(kill) {
    if (!this.job) return;
    if (kill) { this.c.kill(this.job.pid, 9); this.c.waitpid(this.job.pid, new Int32Array(1).buffer, 0); }
    this.c.close(this.job.fd);
    this.g.void.g_spawn_close_pid(this.job.pid);
    this.job = null;
  }

  close() {
    if (this.app) delete this.app.ensureWindowVisible;
    if (this.timer) this.g.g_source_remove(this.timer);
    this.release(true);
  }
}
