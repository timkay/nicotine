import {nativeArguments} from '../../../js/nicotine/process.js';

// Hyprland adds its own border even to GTK/Qt's undecorated windows.
// Change only this process's live window; never install a desktop rule.
export class HyprlandBorder {
  constructor() {
    this.libc = Native.library('libc.so.6');
    this.enabled = !!this.libc.str.getenv('HYPRLAND_INSTANCE_SIGNATURE');
    this.attempts = 0;
    this.pid = 0;
    if (!this.enabled) return;
    this.glib = Native.library('libglib-2.0.so.0');
    const owner = this.libc.getpid();
    this.arguments = nativeArguments(['timeout', '--signal=KILL', '2s',
      'hyprctl', 'dispatch',
      `hl.dsp.window.set_prop({window="pid:${owner}",prop="border_size",value="0"})`]);
  }

  update() {
    if (!this.enabled) return;
    if (this.pid) {
      const status = new Int32Array(1);
      const result = this.libc.waitpid(this.pid, status.buffer, 1);
      if (result === 0) return;
      this.glib.void.g_spawn_close_pid(this.pid);
      this.pid = 0;
      if (result > 0 && status[0] === 0) { this.enabled = false; return; }
    }
    if (this.attempts >= 5) {
      this.enabled = false;
      console.error('Clock: Hyprland could not remove this window\'s border.');
      return;
    }
    if (Date.now() < (this.nextAttempt || 0)) return;
    this.attempts++;
    this.nextAttempt = Date.now() + 500;
    const child = new Int32Array(1);
    // Reap the child ourselves; search PATH; discard command stdout/stderr.
    // No shell, configuration write, global rule, or synchronous UI wait.
    if (this.glib.g_spawn_async(null, this.arguments.pointers.buffer, null, 2 | 4 | 8 | 16,
        undefined, null, child.buffer, null)) this.pid = child[0];
  }

  close() {
    if (!this.pid) return;
    // The timeout bounds cleanup even if the compositor stops responding.
    this.libc.waitpid(this.pid, new Int32Array(1).buffer, 0);
    this.glib.void.g_spawn_close_pid(this.pid);
    this.pid = 0;
  }
}
