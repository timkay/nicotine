// Android's UI Looper watches native descriptors on the same thread as QuickJS.
// No worker process, Java class or additional host permission is needed.
export class SocketEvents {
  constructor(wake) {
    this.android = Native.library('libandroid.so');
    this.loop = this.android.ptr.ALooper_forThread();
    if (Native.isNull(this.loop)) throw Error('No Android UI Looper is available');
    this.watches = new Set();
    this.callback = Native.callback.i32(0, 0, null, descriptor => { wake(descriptor); return 1; });
  }
  watch(socket, read, write) {
    const events = (read ? 1 : 0) | (write ? 2 : 0);
    if (!events) { this.remove(socket); return; }
    if (this.android.ALooper_addFd(this.loop, socket, -2, events, this.callback, null) < 0)
      throw Error('Cannot watch Android socket');
    this.watches.add(socket);
  }
  remove(socket) {
    if (!this.watches.delete(socket)) return;
    this.android.ALooper_removeFd(this.loop, socket);
  }
  close() { for (const socket of [...this.watches]) this.remove(socket); }
}
