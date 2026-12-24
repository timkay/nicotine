import { Buffer } from '../../buffer.js';
import { NodeError } from '../../errors.js';
import { StringDecoder } from '../../string-decoder.js';
import { TextRecords } from '../../../text-records.js';
import { MAX_MESSAGE, exceedsMessageLimit } from '../ipc-limit.js';
import { wide } from '../../../nicotine/text.js';
import { host } from '../host.js';
import { setInterval, clearInterval } from './timers.js';

const PENDING = 997, INCOMPLETE = 996;
let nextPipe = 0;

function failure(operation, code = host().kernel.GetLastError()) {
  const error = new NodeError('EIO', operation + ' (Windows ' + code + ')');
  error.windowsCode = code;
  return error;
}

// Both ends are overlapped byte pipes. Only the child descriptor duplicate is
// inheritable, and Processes.start puts it in its explicit handle allowlist.
export function ipcPair() {
  const kernel = host().kernel;
  const name = wide('\\\\.\\pipe\\thingcontrol-node-ipc-' +
    kernel.u32.GetCurrentProcessId() + '-' + Date.now() + '-' + nextPipe++);
  const parent = kernel.i64.CreateNamedPipeW(name, 3 | 0x40000000 | 0x80000,
    8, 1, 65536, 65536, 0, null); // reject remote clients
  if (parent === -1n) throw failure('CreateNamedPipeW');
  let child = -1n;
  try {
    child = kernel.i64.CreateFileW(name, 0xc0000000 | 0, 0, null, 3, 0x40000000, null);
    if (child === -1n) throw failure('CreateFileW IPC');
    // Opening the client first completes connection without a blocking wait.
    const overlap = new ArrayBuffer(32);
    if (!kernel.ConnectNamedPipe(parent, overlap) && kernel.GetLastError() !== 535)
      throw failure('ConnectNamedPipe');
    return {parent, child};
  } catch (error) {
    if (child !== -1n) kernel.CloseHandle(Native.pointer(child));
    kernel.CloseHandle(Native.pointer(parent));
    throw error;
  }
}

// One read and one write can be outstanding. Buffers and OVERLAPPED structures
// remain strongly owned until completion, including cancellation on teardown.
export class WindowsIpc {
  constructor(handle, owner, childSide = false, closeHandle = null) {
    this.kernel = host().kernel;
    this.handle = Native.pointer(handle);
    this.owner = owner;
    this.childSide = childSide;
    this.closeHandle = closeHandle || (() => this.kernel.CloseHandle(Native.pointer(handle)));
    this.queue = [];
    this.queued = 0;
    this.bytes = Buffer.alloc(0);
    this.decoder = new StringDecoder();
    this.lines = new TextRecords();
    this.closed = false;
    this.closing = false;
    this.read = null;
    this.write = null;
    this.remaining = 0;
    owner.connected = true;
    owner.channel = {
      ref: () => { this.explicitRef = true; this.updateRef(); },
      unref: () => { this.explicitRef = false; this.updateRef(); },
    };
    owner.send = (message, handle, options, callback) => {
      if (typeof handle === 'function') { callback = handle; handle = undefined; }
      else if (typeof options === 'function') callback = options;
      if (callback !== undefined && typeof callback !== 'function') throw new TypeError('callback must be a function');
      if (handle !== undefined && handle !== null)
        throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'IPC handle transfer is not implemented');
      return this.send(message, callback);
    };
    owner.disconnect = () => {
      if (!owner.connected) {
        this.report(new NodeError('ERR_IPC_DISCONNECTED', 'IPC is already disconnected'));
        return;
      }
      owner.connected = false;
      this.closing = true;
      this.timer.ref(); // drain accepted sends before closing
    };
    this.timer = setInterval(() => this.poll(), 5);
    if (childSide) {
      this.timer.unref();
      this.onListener = name => {
        if (name === 'message' || name === 'disconnect') this.updateRef();
      };
      // newListener fires before insertion; defer the count until afterward.
      this.onNewListener = name => Promise.resolve().then(() => this.onListener(name));
      owner.on('newListener', this.onNewListener);
      owner.on('removeListener', this.onListener);
    }
  }

  updateRef() {
    if (this.closed) return;
    const listening = !this.childSide || this.owner.listenerCount('message') > 0 ||
      this.owner.listenerCount('disconnect') > 0;
    const ref = this.closing || this.queued > 0 || (this.explicitRef ?? listening);
    if (ref) this.timer.ref(); else this.timer.unref();
  }

  report(error, callback) {
    Promise.resolve().then(() => callback ? callback(error) : this.owner.emit('error', error));
  }

  send(message, callback) {
    if (!this.owner.connected) {
      this.report(new NodeError('ERR_IPC_CHANNEL_CLOSED', 'Channel closed'), callback);
      return false;
    }
    if (message === undefined || typeof message === 'function' || typeof message === 'symbol')
      throw new NodeError('ERR_INVALID_ARG_TYPE', 'IPC message must be JSON serializable');
    const json = JSON.stringify(message);
    if (json === undefined) throw new NodeError('ERR_INVALID_ARG_TYPE', 'IPC message must be JSON serializable');
    const data = Buffer.from(json + '\n');
    if (data.length > MAX_MESSAGE) throw new NodeError('ERR_OUT_OF_RANGE', 'IPC message exceeds 16 MiB');
    // libuv Windows IPC framing precedes Node's UTF-8 JSON newline protocol.
    const frame = Buffer.alloc(16 + data.length);
    frame.writeUInt32LE(1, 0);
    frame.writeUInt32LE(data.length, 8);
    frame.set(data, 16);
    this.queue.push({frame, offset: 0, callback});
    this.queued += frame.length;
    this.timer.ref();
    return this.queued < 128 * 1024;
  }

  operation(data, writing) {
    const operation = {data, overlap: new ArrayBuffer(32), count: new Uint32Array(1)};
    const ok = writing
      ? this.kernel.WriteFile(this.handle, data, data.byteLength, operation.count.buffer, operation.overlap)
      : this.kernel.ReadFile(this.handle, data, data.byteLength, operation.count.buffer, operation.overlap);
    if (!ok && this.kernel.GetLastError() !== PENDING) throw failure(writing ? 'IPC write' : 'IPC read');
    return operation;
  }

  completed(operation) {
    if (this.kernel.GetOverlappedResult(this.handle, operation.overlap, operation.count.buffer, 0))
      return operation.count[0];
    const code = this.kernel.GetLastError();
    if (code === INCOMPLETE) return null;
    throw failure('IPC completion', code);
  }

  accept(data) {
    this.bytes = this.bytes.length ? Buffer.concat([this.bytes, data]) : data;
    for (;;) {
      if (!this.remaining) {
        if (this.bytes.length < 16) return;
        const flags = this.bytes.readUInt32LE(0), length = this.bytes.readUInt32LE(8);
        if (flags !== 1 || this.bytes.readUInt32LE(12) !== 0 || !length || length > MAX_MESSAGE)
          throw new NodeError('ERR_IPC_MESSAGE', 'Unsupported or invalid libuv IPC frame');
        this.remaining = length;
        this.bytes = this.bytes.subarray(16);
      }
      const size = Math.min(this.remaining, this.bytes.length);
      const text = this.decoder.write(this.bytes.subarray(0, size));
      this.bytes = this.bytes.subarray(size);
      this.remaining -= size;
      if (exceedsMessageLimit(this.lines.length, text, '\n'))
        throw new NodeError('ERR_IPC_MESSAGE', 'IPC JSON exceeds 16 MiB');
      for (const line of this.lines.read(text)) {
        const message = JSON.parse(line);
        const internal = typeof message?.cmd === 'string' && message.cmd.startsWith('NODE_');
        this.owner.emit(internal ? 'internalMessage' : 'message', message, undefined);
      }
      if (this.remaining || !this.bytes.length || this.closed) return;
    }
  }

  poll() {
    if (this.closed) return;
    try {
      // Bound work per turn; full pipe buffers never block timers or sockets.
      for (let turn = 0; turn < 16 && !this.closed; turn++) {
        if (this.queue.length) {
          const entry = this.queue[0];
          this.write ||= this.operation(entry.frame.buffer.slice(
            entry.frame.byteOffset + entry.offset,
            entry.frame.byteOffset + Math.min(entry.frame.length, entry.offset + 65536)), true);
          const size = this.completed(this.write);
          if (size !== null) {
            if (!size) throw failure('Zero-length IPC write', 109);
            this.write = null;
            entry.offset += size;
            this.queued -= size;
            if (entry.offset === entry.frame.length) {
              this.queue.shift();
              if (entry.callback) Promise.resolve().then(() => entry.callback(null));
            }
          }
        }
        if (this.closing && !this.queue.length) { this.close(); return; }
        this.read ||= this.operation(new ArrayBuffer(65536), false);
        const size = this.completed(this.read);
        if (size === null) break;
        const data = this.read.data;
        this.read = null;
        if (!size) { this.close(); return; }
        this.accept(Buffer.from(data, 0, size));
      }
      this.updateRef();
    } catch (error) {
      const eof = [109, 232, 233].includes(error.windowsCode);
      const truncated = this.remaining || this.bytes.length || this.lines.length || this.decoder.pending.length;
      this.close(error);
      if (!eof || truncated) this.report(error);
    }
  }

  close(error = new NodeError('ERR_IPC_CHANNEL_CLOSED', 'Channel closed')) {
    if (this.closed) return;
    this.closed = true;
    this.owner.connected = false;
    clearInterval(this.timer);
    // Cancel and reap before releasing native memory. This waits only for the
    // kernel to finish cancellation, never for the peer to read/write anything.
    for (const operation of [this.read, this.write]) if (operation) {
      this.kernel.CancelIoEx(this.handle, operation.overlap);
      this.kernel.GetOverlappedResult(this.handle, operation.overlap, operation.count.buffer, 1);
    }
    this.closeHandle();
    this.handle = 0n;
    this.read = this.write = null;
    for (const entry of this.queue) this.report(error, entry.callback);
    this.queue = [];
    this.queued = 0;
    if (this.onListener) {
      this.owner.removeListener('newListener', this.onNewListener);
      this.owner.removeListener('removeListener', this.onListener);
    }
    this.owner.channel = null;
    Promise.resolve().then(() => this.owner.emit('disconnect'));
  }
}

export function inheritedIpc(owner) {
  const io = host(), value = io.environment('NODE_CHANNEL_FD');
  if (value === null) return null;
  const mode = io.environment('NODE_CHANNEL_SERIALIZATION_MODE');
  io.setEnvironment('NODE_CHANNEL_FD', null);
  io.setEnvironment('NODE_CHANNEL_SERIALIZATION_MODE', null);
  if (mode && mode !== 'json') throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'Only JSON IPC is supported');
  const fd = Number(value);
  if (!Number.isInteger(fd) || fd < 3 || fd > 2048) throw new NodeError('ERR_IPC_CHANNEL_CLOSED', 'Invalid IPC descriptor');
  const handle = io.libc.i64._get_osfhandle(fd);
  if (handle === -1n) throw new NodeError('ERR_IPC_CHANNEL_CLOSED', 'Missing inherited IPC descriptor');
  // Prevent nested children inheriting the parent's channel and keeping it open.
  if (!io.kernel.SetHandleInformation(Native.pointer(handle), 1, 0)) throw failure('SetHandleInformation');
  return new WindowsIpc(handle, owner, true, () => io.libc._close(fd));
}
