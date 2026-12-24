import { wide } from '../text.js';
let nextClass = 0;

export class SocketEvents {
  constructor(wake) {
    this.user = Native.library('user32.dll');
    this.api = Native.library('ws2_32.dll');
    this.instance = Native.library('kernel32.dll').ptr.GetModuleHandleW(null);
    this.name = wide('NicotineSockets' + ++nextClass);
    this.watches = new Map();
    this.messages = new Map();
    this.nextMessage = 0x8000;
    this.procedure = Native.callback.i64(null, 0, 0n, 0n, (window, message, word, parameter) => {
      if (message >= 0x8000 && message < 0xc000) {
        // A closed socket's queued messages must not wake its replacement,
        // even when Windows immediately reuses the same SOCKET value.
        if (this.messages.get(message) === word)
          wake(word, Number(parameter & 0xffffn), Number((parameter >> 16n) & 0xffffn));
        return 0n;
      }
      return this.user.i64.DefWindowProcW(window, message, word, parameter);
    });
    const definition = new DataView(new ArrayBuffer(72));
    definition.setBigUint64(8, Native.address(this.procedure), true);
    definition.setBigUint64(24, Native.address(this.instance), true);
    definition.setBigUint64(64, Native.address(this.name), true);
    if (!this.user.RegisterClassW(definition.buffer)) throw Error('Cannot register native socket window');
    this.window = this.user.ptr.CreateWindowExW(0, this.name, wide(''), 0, 0, 0, 0, 0, -3n, null, this.instance, null);
    if (Native.isNull(this.window)) { this.user.UnregisterClassW(this.name, this.instance); throw Error('Cannot create native socket window'); }
  }
  watch(socket, read, write) {
    // FD_READ / FD_ACCEPT / FD_CLOSE, and FD_WRITE / FD_CONNECT.
    const flags = (read ? 1 | 8 | 32 : 0) | (write ? 2 | 16 | 32 : 0);
    if (!flags) { this.remove(socket); return; }
    const previous = this.watches.get(socket);
    if (previous?.flags === flags) return;
    let message = previous?.message;
    if (message === undefined) {
      if (this.messages.size >= 0x4000) throw Error('Too many native socket watches');
      do {
        message = this.nextMessage;
        this.nextMessage = message === 0xbfff ? 0x8000 : message + 1;
      } while (this.messages.has(message));
    }
    if (this.api.WSAAsyncSelect(socket, this.window, message, flags)) throw Error('Cannot watch native socket');
    this.watches.set(socket, {flags, message});
    this.messages.set(message, socket);
  }
  remove(socket) {
    const watch = this.watches.get(socket);
    if (!watch) return;
    this.api.WSAAsyncSelect(socket, this.window, watch.message, 0);
    this.watches.delete(socket);
    this.messages.delete(watch.message);
    // Cancelling notifications does not remove messages already queued by
    // Winsock. Drain this registration before its message number can be reused.
    const message = new ArrayBuffer(48); // MSG on Win64.
    while (this.user.PeekMessageW(message, this.window, watch.message, watch.message, 1)) {}
  }
  close() {
    for (const socket of this.watches.keys()) this.remove(socket);
    this.user.DestroyWindow(this.window); this.user.UnregisterClassW(this.name, this.instance);
  }
}
