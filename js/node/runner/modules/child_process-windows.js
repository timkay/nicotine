import { WindowsIpc, ipcPair } from './ipc-windows.js';
import { process as nodeProcess } from './process.js';
import { Processes } from '../../../command-line/lib/windows-process.js';
import { wide, wideText } from '../../../nicotine/text.js';
import { Buffer } from '../../buffer.js';
import { NodeError } from '../../errors.js';
import { EventEmitter } from '../../events.js';
import { Readable, Writable } from '../../stream.js';
import { host } from '../host.js';
import { setInterval, clearInterval } from './timers.js';

export { inheritedIpc } from './ipc-windows.js';

function argumentsFor(file, args, options) {
  if (args && !Array.isArray(args)) { options = args; args = []; }
  args ||= [];
  options ||= {};
  if (options.shell || options.timeout)
    throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'child_process shell and timeout options are not implemented');
  for (const value of [file, ...args])
    if (String(value).includes('\0')) throw new NodeError('ERR_INVALID_ARG_VALUE', 'NUL in process argument');
  const stdio = options.stdio ?? 'pipe';
  const modes = typeof stdio === 'string' ? [stdio, stdio, stdio] : stdio;
  if (!Array.isArray(modes) || modes.some((mode, index) =>
    index < 3 ? ![undefined, null, 'pipe', 'inherit', 'ignore'].includes(mode) :
      ![undefined, null, 'ignore', 'ipc'].includes(mode)))
    throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'Unsupported Windows stdio configuration');
  if (modes.filter(mode => mode === 'ipc').length > 1)
    throw new NodeError('ERR_INVALID_ARG_VALUE', 'Use only one IPC descriptor');
  return {args: args.map(String), options: {...options, stdio: modes}};
}

function launchError(file, native) {
  const code = native.windowsCode;
  const error = new NodeError([2, 3].includes(code) ? 'ENOENT' : code === 5 ? 'EACCES' : 'EIO',
    'spawn ' + file + ' (Windows ' + code + ')');
  error.errno = code;
  error.syscall = 'spawn ' + file;
  error.path = file;
  return error;
}

function executable(kernel, file) {
  const buffer = new ArrayBuffer(65536);
  const size = kernel.SearchPathW(null, wide(file), wide('.exe'), 32768, buffer, null);
  if (!size || size >= 32768) {
    const error = Error('Cannot find executable');
    error.windowsCode = kernel.GetLastError() || 2;
    throw error;
  }
  return wideText(buffer.slice(0, size * 2));
}

// One owned process tree and three pipes. Only duplicated child ends are
// inherited; parent ends close on completion, launch failure or cancellation.
class WindowsChild {
  constructor(file, args, options) {
    this.processes = new Processes(host());
    this.kernel = this.processes.kernel;
    this.pipes = [];
    this.closed = false;
    this.eof = [false, false];
    let pair;
    const ownedStandard = [];
    try {
      const stdio = options.stdio;
      const ipcIndex = Array.isArray(stdio) ? stdio.indexOf('ipc') : -1;
      if (ipcIndex !== -1 && (ipcIndex < 3 || stdio.lastIndexOf('ipc') !== ipcIndex))
        throw new NodeError('ERR_INVALID_ARG_VALUE', 'Use one IPC descriptor after standard streams');
      if (options.serialization && options.serialization !== 'json')
        throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'Only JSON IPC is supported');
      // Node constructs the child environment from enumerable process.env.
      // Passing null would inherit hidden per-drive entries that Node omits.
      const environment = Object.entries(options.env || nodeProcess.env)
        .filter(([name, value]) => value !== undefined && !/^NODE_CHANNEL_(FD|SERIALIZATION_MODE)$/i.test(name))
        .map(([name, value]) => [name, String(value)]);
      if (ipcIndex !== -1) {
        pair = ipcPair();
        environment.push(['NODE_CHANNEL_FD', String(ipcIndex)], ['NODE_CHANNEL_SERIALIZATION_MODE', 'json']);
      }
      const standard = [];
      for (let index = 0; index < 3; index++) {
        const mode = stdio[index] || 'pipe';
        if (mode === 'pipe') {
          const pipe = this.processes.pipe();
          this.pipes[index] = pipe;
          standard.push(index === 0 ? pipe.read : pipe.write);
        } else if (mode === 'inherit') {
          standard.push(this.kernel.i64.GetStdHandle(-10 - index));
        } else {
          const handle = this.kernel.i64.CreateFileW(wide('NUL'),
            index === 0 ? -2147483648 : 0x40000000, 3, null, 3, 0, null);
          if (handle === -1n) throw Error('Cannot open NUL');
          standard.push(handle);
          ownedStandard.push(handle);
        }
      }
      this.native = this.processes.start(executable(this.kernel, file), args, environment, standard, [],
        {...options, descriptors: pair ? [[ipcIndex, pair.child]] : []});
      if (pair) {
        this.processes.close(pair.child);
        this.ipcHandle = pair.parent;
        pair = null;
      }
      this.native.foreground = true;
      for (let index = 0; index < 3; index++)
        if (this.pipes[index]) this.processes.close(standard[index]);
      this.input = this.pipes[0]?.write || 0n;
      this.output = [this.pipes[1]?.read || 0n, this.pipes[2]?.read || 0n];
      this.eof = this.output.map(handle => !handle);
      this.pipes = [];
    } catch (error) {
      if (pair) { this.processes.close(pair.parent); this.processes.close(pair.child); }
      for (const pipe of this.pipes.filter(Boolean)) for (const handle of [pipe.read, pipe.write])
        try { this.processes.close(handle); } catch { /* retain the launch error */ }
      throw error instanceof NodeError ? error : launchError(file, error);
    } finally {
      for (const handle of ownedStandard) this.processes.close(handle);
    }
  }
  closeInput() {
    if (!this.input) return;
    this.processes.close(this.input);
    this.input = 0n;
  }
  write() {
    throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'Windows child stdin writes are not implemented; use files or arguments');
  }
  read(index) {
    if (this.eof[index]) return null;
    const available = new Uint32Array(1), handle = this.output[index];
    if (!this.kernel.PeekNamedPipe(Native.pointer(handle), null, 0, null, available.buffer, null)) {
      const code = this.kernel.GetLastError();
      if ([109, 232].includes(code)) { this.eof[index] = true; return null; }
      throw new NodeError('EIO', 'cannot inspect child output (Windows ' + code + ')');
    }
    if (!available[0]) return null;
    const data = new ArrayBuffer(Math.min(65536, available[0])), count = new Uint32Array(1);
    if (!this.kernel.ReadFile(Native.pointer(handle), data, data.byteLength, count.buffer, null))
      throw new NodeError('EIO', 'cannot read child output');
    return Buffer.from(new Uint8Array(data, 0, count[0]));
  }
  cleanup(kill = false) {
    if (this.closed) return;
    this.closed = true;
    this.ipc?.close();
    if (this.ipcHandle) { this.processes.close(this.ipcHandle); this.ipcHandle = 0n; }
    if (kill && this.native.code === undefined) this.processes.terminate(this.native);
    this.closeInput();
    for (const handle of this.output) if (handle) this.processes.close(handle);
    if (this.native.handle) this.processes.close(this.native.handle);
    // Closing the owned job also cleans up descendants retaining pipe handles.
    if (this.native.job) this.processes.close(this.native.job);
    this.native.handle = 0n;
    this.native.job = 0n;
  }
}

export function spawn(file, args, options) {
  ({args, options} = argumentsFor(file, args, options));
  const child = new EventEmitter();
  child.stdout = new Readable();
  child.stderr = new Readable();
  child.exitCode = null;
  child.signalCode = null;
  child.killed = false;
  child.connected = false;
  child.spawnfile = file;
  child.spawnargs = [file, ...args];
  let process, timer;
  child.stdin = new Writable({
    write(chunk, encoding, done) { try { process.write(chunk); done(); } catch (error) { done(error); } },
    final(done) { try { process?.closeInput(); done(); } catch (error) { done(error); } },
    destroy(error, done) { process?.closeInput(); done(error); },
  });
  child.kill = () => {
    if (!process || process.closed || process.native.code !== undefined) return false;
    child.killed = true;
    process.processes.terminate(process.native);
    return true;
  };
  child.ref = () => { timer?.ref(); return child; };
  child.unref = () => { timer?.unref(); return child; };
  try {
    process = new WindowsChild(file, args, options);
    child.pid = process.native.pid;
    if (process.ipcHandle) {
      process.ipc = new WindowsIpc(process.ipcHandle, child);
      process.ipcHandle = 0n;
    }
    if (!process.input) child.stdin = null;
    if (!process.output[0]) child.stdout = null;
    if (!process.output[1]) child.stderr = null;
    child.stdio = [child.stdin, child.stdout, child.stderr];
    if (Array.isArray(options.stdio))
      for (let index = 3; index < options.stdio.length; index++) child.stdio.push(null);
  } catch (error) {
    process?.cleanup(true);
    Promise.resolve().then(() => {
      child.emit('error', error);
      child.stdout?.push(null); child.stderr?.push(null);
      child.emit('close', -2, null);
    });
    return child;
  }
  Promise.resolve().then(() => child.emit('spawn'));
  const streams = [child.stdout, child.stderr];
  let exited = false;
  timer = setInterval(() => {
    try {
      // Bound each turn so a chatty child cannot starve network/timer work.
      for (let index = 0; index < 2; index++) for (let read = 0; read < 16; read++) {
        if (!streams[index] || streams[index]._paused) break;
        const chunk = process.read(index);
        if (!chunk) break;
        streams[index].push(chunk);
      }
      const code = process.processes.poll(process.native);
      if (code !== null && !exited) {
        exited = true;
        child.exitCode = code;
        child.emit('exit', code, null);
        process.closeInput();
        // Drain final IPC bytes before output cleanup closes the channel.
        process.ipc?.poll();
      }
      // The process can exit while final IPC data is still buffered. Let the
      // channel consume EOF before releasing its handle and emitting close.
      if (exited && process.eof.every(Boolean) && (!process.ipc || process.ipc.closed)) {
        clearInterval(timer);
        process.cleanup();
        streams.forEach(stream => stream?.push(null));
        Promise.resolve().then(() => child.emit('close', child.exitCode, null));
      }
    } catch (error) {
      clearInterval(timer);
      process.cleanup(true);
      streams.forEach(stream => stream?.push(null));
      try { child.emit('error', error); }
      finally { Promise.resolve().then(() => child.emit('close', child.exitCode, child.signalCode)); }
    }
  }, 50);
  return child;
}

export function execFileSync(file, args, options) {
  ({args, options} = argumentsFor(file, args, options));
  if (options.input !== undefined)
    throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'Windows child stdin input is not implemented');
  if (options.stdio.includes('ipc'))
    throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'Synchronous IPC is not supported');
  const process = new WindowsChild(file, args, options);
  const chunks = [[], []], sizes = [0, 0];
  const limit = options.maxBuffer ?? 1024 * 1024;
  try {
    process.closeInput();
    while (true) {
      for (let index = 0; index < 2; index++) {
        const chunk = process.read(index);
        if (chunk) {
          sizes[index] += chunk.length;
          if (sizes[index] > limit) throw new NodeError('ERR_CHILD_PROCESS_STDIO_MAXBUFFER', 'Child output exceeds maxBuffer');
          chunks[index].push(chunk);
        }
      }
      const code = process.processes.poll(process.native);
      if (code !== null && process.eof.every(Boolean)) break;
      process.kernel.void.Sleep(1);
    }
    const output = chunks.map(parts => Buffer.concat(parts));
    if (process.native.code !== 0) {
      const error = Error('Command failed: ' + file);
      error.status = process.native.code;
      error.stdout = output[0]; error.stderr = output[1];
      throw error;
    }
    return options.encoding && options.encoding !== 'buffer' ? output[0].toString(options.encoding) : output[0];
  } finally { process.cleanup(true); }
}
