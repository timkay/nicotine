export class SocketEvents {
  constructor(wake) {
    this.glib = Native.library('libglib-2.0.so.0');
    this.watches = new Map();
    this.callback = Native.callback.i32(0, 0, null, (socket) => { wake(socket); return 1; });
  }
  watch(socket, read, write) {
    const flags = (read ? 1 | 8 | 16 : 0) | (write ? 4 | 8 | 16 : 0);
    if (this.watches.get(socket)?.flags === flags) return;
    this.remove(socket);
    if (!flags) return;
    const id = this.glib.g_unix_fd_add_full(0, socket, flags, this.callback, null, undefined);
    this.watches.set(socket, {id, flags});
  }
  remove(socket) {
    const watch = this.watches.get(socket);
    if (watch) { this.glib.g_source_remove(watch.id); this.watches.delete(socket); }
  }
  close() { for (const socket of this.watches.keys()) this.remove(socket); }
}
