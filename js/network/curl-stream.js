// Experimental duplex HTTP transport. Uses libcurl's socket/timer notifications,
// not a repeating polling timer. Callers must keep callbacks alive until close.
import {networkLoop} from './loop.js';
import {setTimeout, clearTimeout} from '../node/runner/modules/timers.js';

export function openCurlStream(url, headers, onData, onEnd, options = {}) {
  if (nicotine.platform !== 'linux' && nicotine.platform !== 'macos') throw Error('Curl streaming is not available on this platform');
  const curl = Native.library(nicotine.platform === 'macos' ? '/usr/lib/libcurl.4.dylib' : 'libcurl.so.4');
  const libc = Native.library(nicotine.platform === 'macos' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6');
  const loop = networkLoop(), easy = curl.ptr.curl_easy_init(), multi = curl.ptr.curl_multi_init();
  if (Native.isNull(easy) || Native.isNull(multi)) throw Error('Cannot initialize streaming HTTP');
  const watches = new Set(), outgoing = [], keep = [];
  let timer, finished = false, ended = false, paused = false, offset = 0, list = null;
  const running = new Int32Array(1);
  const string = value => { const bytes = new TextEncoder().encode(value + '\0'); keep.push(bytes); return Native.address(bytes.buffer); };
  function close(error) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    for (const fd of watches) loop.remove(fd);
    curl.curl_multi_remove_handle(multi, easy);
    curl.void.curl_easy_cleanup(easy);
    curl.curl_multi_cleanup(multi);
    if (!Native.isNull(list)) curl.void.curl_slist_free_all(list);
    onEnd(error);
  }
  function drive(fd, flags) {
    if (finished) return;
    const code = curl.curl_multi_socket_action(multi, fd, flags, running.buffer);
    if (code) { close(Error('HTTP event processing failed: ' + code)); return; }
    const left = new Int32Array(1);
    const message = curl.ptr.curl_multi_info_read(multi, left.buffer);
    if (!Native.isNull(message)) {
      const bytes = new ArrayBuffer(24); libc.ptr.memcpy(bytes, message, 24n);
      const view = new DataView(bytes);
      if (view.getInt32(0, true) === 1) {
        const result = view.getInt32(16, true);
        close(result ? Error(curl.str.curl_easy_strerror(result)) : null);
      }
    }
  }
  const socket = Native.callback.i32(null, 0, 0, null, null, (_easy, fd, action) => {
    if (action === 4) { loop.remove(fd); watches.delete(fd); }
    else { watches.add(fd); loop.watch(fd, !!(action & 1), !!(action & 2), event => drive(fd, (event.readable ? 1 : 0) | (event.writable ? 2 : 0))); }
    return 0;
  });
  const timeout = Native.callback.i32(null, 0n, null, (_multi, milliseconds) => {
    clearTimeout(timer);
    if (milliseconds >= 0n) timer = setTimeout(() => drive(-1, 0), Number(milliseconds));
    return 0;
  });
  const read = Native.callback.u64(null, 0n, 0n, null, (pointer, size, count) => {
    if (!outgoing.length) { if (ended) return 0n; paused = true; return 0x10000001n; }
    const current = outgoing[0], length = Math.min(Number(size * count), current.length - offset);
    const bytes = current.slice(offset, offset + length);
    libc.ptr.memcpy(pointer, bytes.buffer, BigInt(length)); offset += length;
    if (offset === current.length) { outgoing.shift(); offset = 0; }
    return BigInt(length);
  });
  const write = Native.callback.u64(null, 0n, 0n, null, (pointer, size, count) => {
    const length = Number(size * count), bytes = new ArrayBuffer(length);
    libc.ptr.memcpy(bytes, pointer, BigInt(length));
    try { onData(new Uint8Array(bytes)); return BigInt(length); } catch { return 0n; }
  });
  keep.push(socket, timeout, read, write);
  const set = (option, value) => { if (curl.curl_easy_setopt.variadic(2)(easy, option, value)) throw Error('Cannot configure streaming HTTP'); };
  try {
    curl.curl_multi_setopt.variadic(2)(multi, 20001, Native.address(socket));
    curl.curl_multi_setopt.variadic(2)(multi, 20004, Native.address(timeout));
    set(10002, string(url)); set(10036, string('POST')); set(46, 1n);
    if (options.caFile) set(10065, string(options.caFile));
    set(84, 3n); set(99, 1n); set(20012, Native.address(read)); set(20011, Native.address(write));
    for (const [key, value] of Object.entries(headers)) list = curl.ptr.curl_slist_append(list, `${key}: ${value}`);
    set(10023, Native.address(list));
    if (curl.curl_multi_add_handle(multi, easy)) throw Error('Cannot start streaming HTTP');
  } catch (error) { close(error); throw error; }
  function resume() { if (paused) { paused = false; curl.curl_easy_pause(easy, 0); } }
  return {write(bytes) { if (finished || ended) throw Error('Stream closed'); if (bytes.length) outgoing.push(new Uint8Array(bytes)); resume(); },
    end() { ended = true; resume(); }, cancel() { close(Error('Stream cancelled')); }, keep};
}
