import {nativeArguments} from '../process.js';
import {SocketEvents} from './socket-events.js';

// The App Server speaks JSONL over stdin/stdout. Keep stderr separate, preserve
// partial writes, and let the native run loop wake us for pipe readiness.
export class AgentProcess {
  constructor(program, receive, failed, args = ['app-server']) {
    this.receive = receive;
    this.failed = failed;
    this.mac = nicotine.platform === 'macos';
    this.c = Native.library(this.mac ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6');
    this.events = new SocketEvents(fd => this.wake(fd));
    this.queue = [];
    const c = this.c, pipes = [], actions = new ArrayBuffer(1024), attributes = new ArrayBuffer(1024);
    let actionsReady = false, attributesReady = false;
    const check = result => { if (result) throw Error('Cannot start agent (' + result + ')'); };
    try {
      for (let index = 0; index < 3; index++) {
        const pair = new Int32Array(2);
        check(index === 0 ? c.socketpair(1, 1, 0, pair.buffer) : c.pipe(pair.buffer));
        pipes.push([...pair]);
        for (const fd of pair) check(c.fcntl.variadic(2)(fd, 2, 1));
      }
      [this.writer, this.reader, this.stderr] = [pipes[0][1], pipes[1][0], pipes[2][0]];
      for (const fd of [this.writer, this.reader, this.stderr]) {
        const flags = c.fcntl.variadic(2)(fd, 3, 0);
        check(c.fcntl.variadic(2)(fd, 4, flags | (this.mac ? 4 : 2048)));
      }
      if (this.mac) check(c.setsockopt(this.writer, 65535, 0x1022, new Int32Array([1]).buffer, 4));
      check(c.posix_spawn_file_actions_init(actions)); actionsReady = true;
      check(c.posix_spawnattr_init(attributes)); attributesReady = true;
      check(c.posix_spawnattr_setflags(attributes, 2)); // POSIX_SPAWN_SETPGROUP
      check(c.posix_spawnattr_setpgroup(attributes, 0));
      [pipes[0][0], pipes[1][1], pipes[2][1]].forEach((fd, target) => check(c.posix_spawn_file_actions_adddup2(actions, fd, target)));
      for (const fd of pipes.flat()) check(c.posix_spawn_file_actions_addclose(actions, fd));
      const slot = this.mac ? c.ptr._NSGetEnviron() : Native.library('libdl.so.2').ptr.dlsym(null, 'environ');
      const env = new BigUint64Array(1), pid = new Int32Array(1);
      c.ptr.memcpy(env.buffer, slot, 8n);
      const argv = nativeArguments([program, ...args]);
      check(c.posix_spawnp(pid.buffer, program, actions, attributes, argv.pointers.buffer, Native.pointer(env[0])));
      this.pid = pid[0];
      for (const fd of [pipes[0][0], pipes[1][1], pipes[2][1]]) c.close(fd);
    } catch (error) {
      for (const fd of pipes.flat()) c.close(fd);
      this.events.close();
      throw error;
    } finally {
      if (actionsReady) c.posix_spawn_file_actions_destroy(actions);
      if (attributesReady) c.posix_spawnattr_destroy(attributes);
    }
    try {
      this.events.watch(this.reader, true, false);
      this.events.watch(this.stderr, true, false);
    } catch (error) {
      this.close();
      throw error;
    }
  }
  send(bytes) {
    if (this.closed) throw Error('Codex App Server is closed');
    if (this.queue.reduce((total, item) => total + item.bytes.length, 0) + bytes.length > 1048576)
      throw Error('Codex input queue is full');
    this.queue.push({bytes, offset:0});
    this.events.watch(this.writer, false, true);
  }
  wake(fd) {
    if (this.closed) return;
    try {
      if (fd === this.writer) {
        // Check the child before writing to avoid a dead pipe on normal exit.
        this.tick();
        if (this.closed) return;
        for (let index = 0; index < 16 && this.queue.length; index++) {
          const item = this.queue[0], remaining = item.bytes.slice(item.offset);
          const count = Number(this.c.i64.send(fd, remaining.buffer, BigInt(remaining.length), this.mac ? 0 : 16384));
          if (count < 0) { if (this.pending()) break; throw Error('Codex input pipe failed'); }
          item.offset += count;
          if (item.offset === item.bytes.length) this.queue.shift();
        }
        this.events.watch(fd, false, this.queue.length > 0);
      } else {
        for (let index = 0; index < 16; index++) {
          const bytes = new Uint8Array(16384);
          const count = Number(this.c.i64.read(fd, bytes.buffer, BigInt(bytes.length)));
          if (count < 0) { if (this.pending()) break; throw Error('Codex output pipe failed'); }
          if (!count) { this.events.remove(fd); return; }
          this.receive(bytes.slice(0, count), fd === this.stderr);
          if (this.closed) return;
        }
        this.events.watch(fd, true, false);
      }
    } catch (error) { this.close(); this.failed(error.message); }
  }
  pending() {
    const code = new Int32Array(1);
    this.c.ptr.memcpy(code.buffer, this.mac ? this.c.ptr.__error() : this.c.ptr.__errno_location(), 4n);
    return [4, this.mac ? 35 : 11].includes(code[0]);
  }
  tick() {
    if (this.closed) return;
    const status = new Int32Array(1);
    if (this.c.waitpid(this.pid, status.buffer, 1) === this.pid) {
      // Deliver the last complete JSON lines before reporting process exit.
      this.wake(this.reader); this.wake(this.stderr);
      this.close(true); this.failed('Codex App Server exited (' + status[0] + ')');
    }
  }
  close(reaped = false) {
    if (this.closed) return;
    this.closed = true;
    this.events.close();
    for (const fd of [this.writer, this.reader, this.stderr]) this.c.close(fd);
    if (!reaped) {
      this.c.kill(-this.pid, 9); // Own process group, including task children.
      this.c.waitpid(this.pid, new Int32Array(1).buffer, 0);
    }
  }
}
