// Consume blocked POSIX signals from the event loop. Never enter QuickJS from
// an asynchronous signal handler or a foreign Windows console-control thread.
export class ProcessSignals {
  constructor(io, emit, platform) {
    this.io = io;
    this.emit = emit;
    this.platform = platform;
    this.entries = new Map();
    this.block = platform === 'macos' ? 1 : 0;
    this.names = {SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGTERM: 15, SIGWINCH: 28,
      SIGUSR1: platform === 'macos' ? 30 : 10, SIGUSR2: platform === 'macos' ? 31 : 12};
  }
  get active() { return this.entries.size > 0; }
  mask(number) {
    const mask = new ArrayBuffer(128);
    this.io.libc.sigemptyset(mask);
    this.io.libc.sigaddset(mask, number);
    return mask;
  }
  add(name) {
    const number = this.names[name];
    if (!number || this.entries.has(name)) return;
    if (this.platform === 'windows') {
      const error = new Error('Windows console signal delivery is not implemented');
      error.code = 'ERR_METHOD_NOT_IMPLEMENTED';
      throw error;
    }
    const libc = this.io.libc, mask = this.mask(number);
    const previous = new ArrayBuffer(128), action = new ArrayBuffer(256);
    if (libc.sigaction(number, null, action)) throw Error('Cannot inspect signal ' + name);
    if (libc.sigprocmask(this.block, mask, previous)) throw Error('Cannot block signal ' + name);
    // An inherited SIG_IGN would discard signals even while blocked. Reset it
    // while caught, then restore the complete original disposition on removal.
    libc.ptr.signal(number, 0n);
    this.entries.set(name, {number, mask, action, blocked: libc.sigismember(previous, number) === 1});
  }
  remove(name) {
    const entry = this.entries.get(name);
    if (!entry) return;
    const libc = this.io.libc;
    if (libc.sigaction(entry.number, entry.action, null)) throw Error('Cannot restore signal ' + name);
    if (!entry.blocked && libc.sigprocmask(this.block + 1, entry.mask, null)) throw Error('Cannot unblock signal ' + name);
    this.entries.delete(name);
  }
  poll() {
    if (!this.active) return;
    const pending = new ArrayBuffer(128), received = new Int32Array(1), libc = this.io.libc;
    if (libc.sigpending(pending)) throw Error('Cannot inspect pending process signals');
    for (const [name, entry] of [...this.entries]) {
      if (!this.entries.has(name) || libc.sigismember(pending, entry.number) !== 1) continue;
      if (libc.sigwait(entry.mask, received.buffer)) throw Error('Cannot consume signal ' + name);
      this.emit(name, received[0]);
    }
  }
  close() { for (const name of [...this.entries.keys()]) this.remove(name); }
}
