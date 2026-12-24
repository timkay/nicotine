// Node's default fork IPC protocol uses newline-delimited UTF-8 JSON over an
// inherited Unix socket. Wake only when the socket is ready.
import {Buffer} from '../buffer.js';
import {arrayBuffer} from '../data.js';
import {StringDecoder} from '../string-decoder.js';
import {TextRecords} from '../../text-records.js';
import {MAX_MESSAGE, exceedsMessageLimit} from './ipc-limit.js';
import {NodeError} from '../errors.js';
import {host} from './host.js';
import {networkLoop} from '../../network/loop.js';

const BACKPRESSURE = 128 * 1024;

export function inheritedIpc(owner) {
  const io = host(), raw = io.environment('NODE_CHANNEL_FD');
  if (raw === null || raw === undefined) return;
  const fd = Number(raw);
  if (!Number.isInteger(fd) || fd < 0) throw new NodeError('ERR_INVALID_ARG_VALUE', 'Invalid IPC descriptor');
  const serialization = io.environment('NODE_CHANNEL_SERIALIZATION_MODE');
  if (serialization && serialization !== 'json') throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'IPC serialization mode is unsupported');
  io.setEnvironment('NODE_CHANNEL_FD', null);
  io.setEnvironment('NODE_CHANNEL_SERIALIZATION_MODE', null);
  attachForkChannel(owner, fd);
}

// Also used for the parent endpoint created by child_process.fork().
export function attachForkChannel(endpoint, fd) {
  const io = host(), loop = networkLoop();
  const flags = io.libc.fcntl.variadic(2)(fd, 3, 0);
  if (flags < 0 || io.libc.fcntl.variadic(2)(fd, 4, flags | (nicotine.platform === 'linux' ? 2048 : 4)) < 0)
    throw new NodeError('EIO', 'Cannot configure IPC channel');
  if (nicotine.platform === 'macos') {
    const yes = new Int32Array([1]);
    if (io.libc.setsockopt(fd, 0xffff, 0x1022, yes.buffer, 4) !== 0)
      throw new NodeError('EIO', 'Cannot protect IPC channel against SIGPIPE');
  }
  let open = true, disconnecting = false, pendingBytes = 0, queued = 0;
  const lines = new TextRecords(), decoder = new StringDecoder();
  const writes = [];
  const wouldBlock = error => error === 11 || error === 35;
  let referenced = false;
  const watch = () => { if (open) loop.watch(fd, true, writes.length > 0, step, referenced); };
  const refreshRef = () => { referenced = !!(endpoint.listenerCount('message') || endpoint.listenerCount('disconnect') || writes.length); watch(); };
  const close = error => {
    if (!open) return;
    open = false;
    endpoint.connected = false;
    loop.remove(fd);
    io.libc.close(fd);
    for (const item of writes.splice(0)) item.callback?.(error || new NodeError('ERR_IPC_CHANNEL_CLOSED', 'IPC channel is closed'));
    queued = 0;
    endpoint.emit('disconnect');
  };
  function step(event) {
    if (!open) return;
    for (let attempt = 0; event.readable && open && attempt < 16; attempt++) {
      const memory = new ArrayBuffer(65536);
      const count = Number(io.libc.i64.read(fd, memory, 65536n));
      if (count < 0) {
        const code = io.errno();
        if (wouldBlock(code)) break;
        if (code === 4) continue;
        close(new NodeError('EIO', 'IPC read failed')); return;
      }
      if (count === 0) { close(); return; }
      const bytes = Buffer.from(memory, 0, count);
      if (exceedsMessageLimit(pendingBytes, bytes, 10)) {
        close(new NodeError('ERR_IPC_CHANNEL_CLOSED', 'IPC message is too large')); return;
      }
      const last = bytes.lastIndexOf(10);
      pendingBytes = last < 0 ? pendingBytes + count : count - last - 1;
      for (const line of lines.read(decoder.write(bytes))) {
        let message;
        try { message = JSON.parse(line); }
        catch (error) { close(new NodeError('ERR_IPC_CHANNEL_CLOSED', 'Invalid IPC message')); return; }
        endpoint.emit('message', message);
      }
    }
    for (let attempts = 0; event.writable && open && writes.length && attempts < 16; attempts++) {
      const item = writes[0], part = item.bytes.subarray(item.offset, item.offset + 65536);
      const sent = Number(io.libc.i64.send(fd, arrayBuffer(part), BigInt(part.length), nicotine.platform === 'linux' ? 0x4000 : 0));
      if (sent < 0) {
        const code = io.errno();
        if (wouldBlock(code)) break;
        if (code === 4) continue;
        close(new NodeError('EPIPE', 'IPC write failed')); return;
      }
      if (!sent) break;
      item.offset += sent; queued -= sent;
      if (item.offset === item.bytes.length) { writes.shift(); item.callback?.(null); }
    }
    if (disconnecting && !writes.length) { close(); return; }
    refreshRef();
  }
  watch();
  endpoint.connected = true;
  endpoint.channel = {ref: () => { referenced = true; watch(); }, unref: () => { referenced = false; watch(); }, hasRef: () => referenced};
  endpoint.send = (message, handle, options, callback) => {
    if (typeof handle === 'function') { callback = handle; handle = undefined; options = undefined; }
    else if (typeof options === 'function') { callback = options; options = undefined; }
    if (handle != null || options?.serialization) throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'IPC handle passing is unsupported');
    if (!open || disconnecting) { const error = new NodeError('ERR_IPC_CHANNEL_CLOSED', 'IPC channel is closed'); if (callback) callback(error); else throw error; return false; }
    const text = JSON.stringify(message);
    if (text === undefined) throw new NodeError('ERR_INVALID_ARG_TYPE', 'IPC message is not serializable');
    const bytes = Buffer.from(text + '\n');
    if (bytes.length > MAX_MESSAGE) throw new NodeError('ERR_OUT_OF_RANGE', 'IPC message is too large');
    writes.push({bytes, offset: 0, callback}); queued += bytes.length; refreshRef();
    return queued < BACKPRESSURE;
  };
  endpoint.disconnect = () => {
    if (!open || disconnecting) throw new NodeError('ERR_IPC_DISCONNECTED', 'IPC channel is already disconnected');
    disconnecting = true;
    endpoint.connected = false;
    if (!writes.length) close();
  };
  endpoint.on('newListener', name => { if (name === 'message' || name === 'disconnect') { referenced = true; watch(); } });
  endpoint.on('removeListener', name => { if (name === 'message' || name === 'disconnect') refreshRef(); });
}
