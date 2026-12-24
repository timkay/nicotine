import { bytesOf } from '../../../bytes.js';
import { arrayBuffer, asBytes, textFrom } from '../../data.js';
import { NodeError } from '../../errors.js';
import { host } from '../host.js';
import { Buffer } from '../../buffer.js';
import { Readable, Writable, Duplex } from '../../stream.js';
import { EventEmitter } from '../../events.js';
import { setInterval, clearInterval } from './timers.js';
import { attachForkChannel } from '../ipc-posix.js';

export { inheritedIpc } from '../ipc-posix.js';

const LIMIT = 8 * 1024 * 1024;

function pipe(io) {
  const fds = new Int32Array(2);
  if (io.libc.pipe(fds.buffer) !== 0) throw new NodeError('EIO', 'pipe failed');
  return [fds[0], fds[1]];
}

function readSome(io, fd) {
  const bytes = new ArrayBuffer(65536);
  for (;;) {
    const count = Number(io.libc.i64.read(fd, bytes, 65536n));
    if (count > 0) return new Uint8Array(bytes, 0, count);
    if (count === 0) return new Uint8Array();
    if (io.errno() !== 4) throw new NodeError('EIO', 'cannot read child pipe');
  }
}

function readPipes(io, left, right) {
  const open = [true, true];
  const chunks = [[], []];
  const fds = [left, right];
  const totals = [0, 0];
  while (open[0] || open[1]) {
    const buffer = new ArrayBuffer(16);
    const view = new DataView(buffer);
    const index = [];
    for (let slot = 0; slot < 2; slot++) {
      if (!open[slot]) continue;
      const offset = index.length * 8;
      view.setInt32(offset, fds[slot], true);
      view.setInt16(offset + 4, 1, true);
      index.push(slot);
    }
    const ready = io.libc.poll(buffer, nicotine.platform === 'linux' ? BigInt(index.length) : index.length, -1);
    if (ready < 0) {
      if (io.errno() === 4) continue;
      throw new NodeError('EIO', 'poll failed');
    }
    for (let slot = 0; slot < index.length; slot++) {
      const revents = view.getInt16(slot * 8 + 6, true);
      const which = index[slot];
      if (revents & 1) {
        const data = readSome(io, fds[which]);
        if (!data.length) open[which] = false;
        else {
          totals[which] += data.length;
          if (totals[which] > LIMIT) throw new NodeError('ERR_CHILD_PROCESS_STDIO_MAXBUF', 'child output exceeds 8 MiB');
          chunks[which].push(data);
        }
      } else if (revents & 0x10) open[which] = false;
    }
  }
  return chunks.map(parts => {
    const output = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let offset = 0;
    for (const part of parts) { output.set(part, offset); offset += part.length; }
    return output;
  });
}

function wait(io, child) {
  const status = new Int32Array(1);
  for (;;) {
    if (io.libc.waitpid(child, status.buffer, 0) === child) break;
    if (io.errno() !== 4) throw new NodeError('EIO', 'waitpid failed');
  }
  const signal = status[0] & 127;
  return signal ? 128 + signal : (status[0] >> 8) & 255;
}

function resetChildSignalMask(io) {
  // ProcessSignals blocks subscribed signals in the parent. exec preserves
  // that mask, but a new child must receive ordinary SIGTERM/SIGINT normally.
  // Node's ignored SIGPIPE must not carry into external child programs.
  io.libc.ptr.signal(13, 0n);
  const empty = new ArrayBuffer(128);
  return io.libc.sigemptyset(empty) === 0 &&
    io.libc.sigprocmask(nicotine.platform === 'macos' ? 3 : 2, empty, null) === 0;
}

export function execFileSync(file, args, options) {
  if (args && !Array.isArray(args)) { options = args; args = []; }
  args = args || [];
  options = options || {};
  if (options.shell) throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'execFileSync does not run a shell');
  if (options.env || options.timeout || options.input)
    throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'execFileSync env, timeout, and input options are not implemented');
  for (const value of [file, ...args]) {
    if (String(value).includes('\0')) throw new NodeError('ERR_INVALID_ARG_VALUE', 'NUL in process argument');
  }
  const io = host();
  const stdout = pipe(io), stderr = pipe(io), errors = pipe(io);
  if (io.libc.fcntl.variadic(2)(errors[1], 2, 1)) {
    for (const fd of [...stdout, ...stderr, ...errors]) io.close(fd);
    throw new NodeError('EIO', 'cannot protect child status pipe');
  }
  const child = io.libc.fork();
  if (child < 0) {
    for (const fd of [...stdout, ...stderr, ...errors]) io.close(fd);
    throw new NodeError('EAGAIN', 'cannot fork');
  }
  if (child === 0) {
    const fail = code => {
      try { io.writeBytes(errors[1], new Int32Array([code]).buffer); } catch { /* the parent reports the exit */ }
      io.libc.void._exit(code === 2 ? 127 : 126);
    };
    io.close(stdout[0]); io.close(stderr[0]); io.close(errors[0]);
    const input = io.libc.open.variadic(2)('/dev/null', 0, 0);
    if (input < 0 || io.libc.dup2(input, 0) < 0) fail(126);
    if (input > 0) io.libc.close(input);
    if (io.libc.dup2(stdout[1], 1) < 0 || io.libc.dup2(stderr[1], 2) < 0) fail(126);
    if (stdout[1] > 2) io.libc.close(stdout[1]);
    if (stderr[1] > 2) io.libc.close(stderr[1]);
    if (options.cwd && io.libc.chdir(options.cwd) !== 0) fail(2);
    if (!resetChildSignalMask(io)) fail(126);
    const values = [file, ...args];
    const strings = values.map(value => bytesOf(String(value) + '\0').buffer);
    const argv = new BigUint64Array([...strings.map(value => Native.address(value)), 0n]);
    io.libc.execvp(file, argv.buffer);
    fail(io.errno() || 126);
  }
  io.close(stdout[1]); io.close(stderr[1]); io.close(errors[1]);
  let waited = false;
  try {
    const message = readSome(io, errors[0]);
    if (message.length) {
      waited = true;
      const launch = message.length >= 4 ? new DataView(message.buffer, message.byteOffset, 4).getInt32(0, true) : 126;
      wait(io, child);
      throw new NodeError(launch === 2 ? 'ENOENT' : 'ERR_CHILD_PROCESS', 'Cannot execute ' + file);
    }
    const [out, err] = readPipes(io, stdout[0], stderr[0]);
    waited = true;
    const status = wait(io, child);
    if (status !== 0) {
      const error = new NodeError('ERR_CHILD_PROCESS', 'Command failed: ' + file + ' ' + args.join(' '));
      error.status = status;
      error.stdout = Buffer.from(out);
      error.stderr = Buffer.from(err);
      throw error;
    }
    if (options.encoding) return textFrom(out);
    return Buffer.from(out);
  } finally {
    io.close(stdout[0]); io.close(stderr[0]); io.close(errors[0]);
    if (!waited) {
      try { io.libc.kill(child, 9); } catch { /* already gone */ }
      try { wait(io, child); } catch { /* the original error remains */ }
    }
  }
}

export function spawn(file, args, options) {
  if (args && !Array.isArray(args)) { options = args; args = []; }
  args = args || [];
  options = options || {};
  if (options.shell || options.timeout)
    throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'spawn shell and timeout options are not implemented');
  let environment;
  if (options.env !== undefined) {
    if (!options.env || typeof options.env !== 'object') throw new NodeError('ERR_INVALID_ARG_TYPE', 'env must be an object');
    environment = [];
    for (const [name, value] of Object.entries(options.env)) {
      if (value === undefined) continue;
      const text = String(value);
      if (!name || name.includes('=') || name.includes('\0') || text.includes('\0'))
        throw new NodeError('ERR_INVALID_ARG_VALUE', 'Invalid child environment');
      environment.push([name, text]);
    }
  }
  for (const value of [file, ...args]) {
    if (String(value).includes('\0')) throw new NodeError('ERR_INVALID_ARG_VALUE', 'NUL in process argument');
  }
  const io = host();
  const inheritedNames = environment ? io.environments().map(entry => entry.slice(0, entry.indexOf('='))) : null;
  const stdio = options.stdio ?? 'pipe';
  if (typeof stdio !== 'string' && !Array.isArray(stdio))
    throw new NodeError('ERR_INVALID_ARG_VALUE', 'Invalid child stdio');
  const standard = Array.isArray(stdio) ? [stdio[0] ?? 'pipe', stdio[1] ?? 'pipe', stdio[2] ?? 'pipe'] : [stdio, stdio, stdio];
  if (standard.some(mode => !['pipe', 'ignore', 'inherit'].includes(mode)))
    throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'Unsupported standard child stdio');
  const modes = Array.isArray(stdio) ? stdio.slice(3) : [];
  for (const value of modes) {
    const mode = value ?? 'ignore';
    if (!['pipe', 'ignore', 'inherit'].includes(mode) && !(mode === 'ipc' && options.nodeForkIpc))
      throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'Unsupported extra child stdio');
  }
  const stdin = pipe(io), stdout = pipe(io), stderr = pipe(io), errors = pipe(io);
  const extras = [];
  for (let index = 0; index < modes.length; index++) {
    const mode = modes[index] ?? 'ignore';
    if (mode === 'pipe') {
      const pair = new Int32Array(2);
      if (io.libc.socketpair(1, 1, 0, pair.buffer) !== 0) {
        for (const fd of [...stdin, ...stdout, ...stderr, ...errors, ...extras.flatMap(item => item.pair)]) io.close(fd);
        throw new NodeError('EIO', 'socketpair failed');
      }
      extras.push({index: index + 3, pair: [pair[0], pair[1]]});
    }
  }
  let ipc;
  if (options.nodeForkIpc) {
    const pair = new Int32Array(2);
    if (io.libc.socketpair(1, 1, 0, pair.buffer) !== 0) {
      for (const fd of [...stdin, ...stdout, ...stderr, ...errors, ...extras.flatMap(item => item.pair)]) io.close(fd);
      throw new NodeError('EIO', 'socketpair failed');
    }
    ipc = [pair[0], pair[1]];
  }
  const pairs = [stdin, stdout, stderr, errors, ...(ipc ? [ipc] : []), ...extras.map(item => item.pair)];
  // dup2 to fd 3 and above must never overwrite another source pipe or the
  // exec-status/IPC descriptors. Relocate all owned descriptors first.
  if (modes.length) {
    const minimum = modes.length + 19;
    for (const pair of pairs) for (let i = 0; i < pair.length; i++) {
      const moved = io.libc.fcntl.variadic(2)(pair[i], 0, minimum); // F_DUPFD
      if (moved < 0) {
        for (const owned of pairs.flat()) try { io.close(owned); } catch {}
        throw new NodeError('EIO', 'Cannot relocate child descriptors');
      }
      io.close(pair[i]); pair[i] = moved;
    }
  }
  const opened = pairs.flat();
  const closeAll = () => { for (const fd of opened) try { io.close(fd); } catch { /* already closed */ } };
  if (io.libc.fcntl.variadic(2)(errors[1], 2, 1)) {
    closeAll();
    throw new NodeError('EIO', 'cannot protect child status pipe');
  }
  // An embedding application can supply a launcher for its own bundled programs.
  // Retain the ordinary ChildProcess contract, including pipes and JSON IPC.
  let delegated;
  try {
    delegated = io.spawnBundledWorker?.({file, args, options, standard,
      sources: [stdin[0], stdout[1], stderr[1]], extras, ipc: ipc?.[1], environment});
  } catch (error) { closeAll(); throw error; }
  const childPid = delegated ? delegated.pid : io.libc.fork();
  if (childPid < 0) { closeAll(); throw new NodeError('EAGAIN', 'cannot fork'); }
  if (childPid === 0) {
    const fail = code => {
      try { io.writeBytes(errors[1], new Int32Array([code]).buffer); } catch { /* the parent reports the exit */ }
      io.libc.void._exit(code === 2 ? 127 : 126);
    };
    io.close(stdin[1]); io.close(stdout[0]); io.close(stderr[0]); io.close(errors[0]);
    for (const extra of extras) io.close(extra.pair[0]);
    if (environment) {
      for (const name of inheritedNames) io.setEnvironment(name, null);
      for (const [name, value] of environment) io.setEnvironment(name, value);
    }
    if (ipc) {
      io.close(ipc[0]);
      io.setEnvironment('NODE_CHANNEL_FD', String(ipc[1]));
      io.setEnvironment('NODE_CHANNEL_SERIALIZATION_MODE', 'json');
    }
    const sources = [stdin[0], stdout[1], stderr[1]];
    for (let target = 0; target < 3; target++) {
      if (standard[target] === 'pipe') {
        if (io.libc.dup2(sources[target], target) < 0) fail(126);
      } else if (standard[target] === 'ignore') {
        const nullFd = io.libc.open.variadic(2)('/dev/null', 2, 0);
        if (nullFd < 0 || io.libc.dup2(nullFd, target) < 0) fail(126);
        if (nullFd !== target) io.libc.close(nullFd);
      }
    }
    for (const fd of [stdin[0], stdout[1], stderr[1]]) if (fd > 2) io.libc.close(fd);
    for (let index = 0; index < modes.length; index++) {
      const mode = modes[index] ?? 'ignore', target = index + 3;
      const extra = extras.find(item => item.index === target);
      if (extra) {
        if (io.libc.dup2(extra.pair[1], target) < 0) fail(126);
        io.libc.close(extra.pair[1]);
      } else if (mode === 'ignore') {
        const nullFd = io.libc.open.variadic(2)('/dev/null', 2, 0);
        if (nullFd < 0 || io.libc.dup2(nullFd, target) < 0) fail(126);
        if (nullFd !== target) io.libc.close(nullFd);
      }
    }
    if (options.detached && io.libc.setsid() < 0) fail(126);
    if (options.cwd && io.libc.chdir(options.cwd) !== 0) fail(2);
    if (!resetChildSignalMask(io)) fail(126);
    const values = [file, ...args];
    const strings = values.map(value => bytesOf(String(value) + '\0').buffer);
    const argv = new BigUint64Array([...strings.map(value => Native.address(value)), 0n]);
    io.libc.execvp(file, argv.buffer);
    fail(io.errno() || 126);
  }
  io.close(stdin[0]); io.close(stdout[1]); io.close(stderr[1]); io.close(errors[1]);
  for (const extra of extras) io.close(extra.pair[1]);
  if (ipc) io.close(ipc[1]);
  const killChild = number => delegated ? delegated.kill(number) : io.libc.kill(childPid, number) === 0;
  const child = new EventEmitter();
  if (ipc) attachForkChannel(child, ipc[0]);
  child.pid = childPid;
  const stdoutStream = new Readable(), stderrStream = new Readable();
  child.stdout = standard[1] === 'pipe' ? stdoutStream : null;
  child.stderr = standard[2] === 'pipe' ? stderrStream : null;
  child.exitCode = null;
  child.signalCode = null;
  child.killed = false;
  let stdinOpen = true;
  let pendingInput;
  let closed = false;
  let reaped = false;
  let launched = false;
  let timer;
  const outOpen = [true, true, true];
  const streams = [stdoutStream, stderrStream];
  const fds = [stdout[0], stderr[0], errors[0]];
  const closeInput = error => {
    if (!stdinOpen) return;
    stdinOpen = false;
    const pending = pendingInput;
    pendingInput = null;
    io.close(stdin[1]);
    if (pending) pending.callback(error || new NodeError('EPIPE', 'Child stdin is closed'));
  };
  const closeExtra = (extra, error) => {
    if (!extra.open) return;
    extra.open = extra.readOpen = extra.writeOpen = false;
    const pending = extra.pending; extra.pending = null;
    io.close(extra.pair[0]);
    if (pending) pending.callback(error || new NodeError('EPIPE', 'Child stdio is closed'));
  };
  const cleanup = kill => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    closeInput();
    for (const fd of fds) io.close(fd);
    for (const extra of extras) closeExtra(extra);
    if (kill && !reaped) {
      killChild(9);
      if (delegated) delegated.wait(false);
      else wait(io, childPid);
      reaped = true;
    }
  };
  const fail = error => {
    cleanup(true);
    if (pendingInput) { const pending = pendingInput; pendingInput = null; pending.callback(error); }
    stdoutStream.push(null);
    stderrStream.push(null);
    for (const extra of extras) extra.stream?.push(null);
    try { child.emit('error', error); }
    finally { child.emit('close', child.exitCode, child.signalCode); }
  };
  const stdinStream = new Writable({
    write(chunk, encoding, callback) {
      if (!stdinOpen) { callback(new NodeError('EPIPE', 'Child stdin is closed')); return; }
      pendingInput = { bytes: asBytes(chunk), offset: 0, callback };
    },
    final(callback) { closeInput(); callback(); },
    destroy(error, callback) { closeInput(error); callback(error); },
  });
  child.stdin = standard[0] === 'pipe' ? stdinStream : null;
  if (!child.stdin) closeInput();
  for (const extra of extras) {
    extra.open = extra.readOpen = extra.writeOpen = true;
    extra.stream = new Duplex({
      read() {},
      write(chunk, encoding, callback) {
        if (!extra.writeOpen) { callback(new NodeError('EPIPE', 'Child stdio is closed')); return; }
        extra.pending = {bytes: asBytes(chunk), offset: 0, callback};
      },
      final(callback) {
        if (extra.writeOpen) { extra.writeOpen = false; io.libc.shutdown(extra.pair[0], 1); }
        callback();
      },
      destroy(error, callback) { closeExtra(extra, error); callback(error); },
    });
  }
  child.stdio = [child.stdin, child.stdout, child.stderr];
  for (let index = 0; index < modes.length; index++)
    child.stdio.push(extras.find(item => item.index === index + 3)?.stream ?? null);
  const signals = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGKILL: 9, SIGTERM: 15 };
  child.kill = (signal = 'SIGTERM') => {
    const number = typeof signal === 'number' ? signal : signals[signal];
    if (!Number.isInteger(number)) throw new NodeError('ERR_UNKNOWN_SIGNAL', 'Unknown signal: ' + signal);
    if (reaped || closed) return false;
    if (!killChild(number)) return false;
    child.killed = true;
    return true;
  };
  child.ref = () => { timer?.ref(); return child; };
  child.unref = () => { timer?.unref(); return child; };
  try {
    // Readiness can become stale after signals; nonblocking descriptors ensure
    // neither output reads nor a large stdin write can freeze the JS loop.
    for (const fd of [...fds, ...(stdinOpen ? [stdin[1]] : []), ...extras.map(item => item.pair[0])]) {
      const flags = io.libc.fcntl.variadic(2)(fd, 3, 0);
      const nonblock = nicotine.platform === 'linux' ? 2048 : 4;
      if (flags < 0 || io.libc.fcntl.variadic(2)(fd, 4, flags | nonblock) < 0)
        throw new NodeError('EIO', 'Cannot make child pipe nonblocking');
    }
    if (nicotine.platform === 'macos') for (const extra of extras) {
      const yes = new Int32Array([1]);
      if (io.libc.setsockopt(extra.pair[0], 0xffff, 0x1022, yes.buffer, 4) !== 0)
        throw new NodeError('EIO', 'Cannot protect child stdio against SIGPIPE');
    }
  } catch (error) {
    Promise.resolve().then(() => fail(error));
    return child;
  }
  const wouldBlock = code => code === 11 || code === 35;
  timer = setInterval(() => {
    try {
      if (pendingInput) {
        const pending = pendingInput;
        for (let attempt = 0; attempt < 16 && pending.offset < pending.bytes.length; attempt++) {
          const remaining = pending.bytes.subarray(pending.offset, pending.offset + 65536);
          const count = Number(io.libc.i64.write(stdin[1], arrayBuffer(remaining), BigInt(remaining.length)));
          if (count < 0) {
            const code = io.errno();
            if (wouldBlock(code)) break;
            if (code === 4) continue;
            pendingInput = null;
            pending.callback(new NodeError('EPIPE', 'Cannot write child stdin'));
            break;
          }
          pending.offset += count;
        }
        if (pendingInput && pending.offset === pending.bytes.length) {
          pendingInput = null;
          pending.callback();
        }
      }
      // Bound work per turn. A persistent child server must leave time for
      // parent timers, clients and other children to make progress.
      for (let index = 0; index < fds.length; index++) {
        if (!outOpen[index] || (index < 2 && (streams[index]._paused ||
            (!streams[index].readableFlowing && streams[index]._queued >= streams[index].highWaterMark)))) continue;
        for (let attempt = 0; attempt < 16; attempt++) {
          const bytes = new ArrayBuffer(65536);
          const count = Number(io.libc.i64.read(fds[index], bytes, 65536n));
          if (count < 0) {
            const code = io.errno();
            if (wouldBlock(code)) break;
            if (code === 4) continue;
            throw new NodeError('EIO', 'Cannot read child pipe');
          }
          if (count === 0) {
            outOpen[index] = false;
            if (index === 2 && !launched) { launched = true; child.emit('spawn'); }
            break;
          }
          if (index === 2) {
            const code = new DataView(bytes).getInt32(0, true);
            throw new NodeError(code === 2 ? 'ENOENT' : 'ERR_CHILD_PROCESS', 'Cannot execute ' + file);
          }
          if (!streams[index].push(Buffer.from(new Uint8Array(bytes, 0, count)))) break;
        }
      }
      for (const extra of extras) {
        if (!extra.open) continue;
        if (extra.pending) {
          const pending = extra.pending;
          for (let attempt = 0; attempt < 16 && pending.offset < pending.bytes.length; attempt++) {
            const part = pending.bytes.subarray(pending.offset, pending.offset + 65536);
            const count = Number(io.libc.i64.send(extra.pair[0], arrayBuffer(part), BigInt(part.length),
              nicotine.platform === 'linux' ? 0x4000 : 0));
            if (count < 0) {
              const code = io.errno();
              if (wouldBlock(code)) break;
              if (code === 4) continue;
              extra.pending = null;
              pending.callback(new NodeError('EPIPE', 'Cannot write child stdio'));
              break;
            }
            if (!count) break;
            pending.offset += count;
          }
          if (extra.pending && pending.offset === pending.bytes.length) {
            extra.pending = null; pending.callback();
          }
        }
        const stream = extra.stream;
        if (!extra.readOpen || stream._paused || (!stream.readableFlowing && stream._queued >= stream.highWaterMark)) continue;
        for (let attempt = 0; attempt < 16; attempt++) {
          const bytes = new ArrayBuffer(65536);
          const count = Number(io.libc.i64.read(extra.pair[0], bytes, 65536n));
          if (count < 0) {
            const code = io.errno();
            if (wouldBlock(code)) break;
            if (code === 4) continue;
            throw new NodeError('EIO', 'Cannot read child stdio');
          }
          if (!count) { extra.readOpen = false; stream.push(null); break; }
          if (!stream.push(Buffer.from(new Uint8Array(bytes, 0, count)))) break;
        }
      }
      if (!reaped) {
        const status = new Int32Array(1);
        let result;
        if (delegated) {
          const code = delegated.wait(true);
          result = code === null ? 0 : childPid;
          if (code !== null) status[0] = code;
        } else result = io.libc.waitpid(childPid, status.buffer, 1); // WNOHANG
        if (result === childPid) {
          reaped = true;
          const signal = status[0] & 127;
          child.signalCode = signal ? Object.keys(signals).find(name => signals[name] === signal) || signal : null;
          child.exitCode = signal ? null : (status[0] >> 8) & 255;
          child.emit('exit', child.exitCode, child.signalCode);
          closeInput();
        } else if (result < 0 && io.errno() !== 4) throw new NodeError('EIO', 'Cannot reap child');
      }
      if (reaped && outOpen.every(open => !open) && extras.every(extra => !extra.readOpen)) {
        cleanup(false);
        stdoutStream.push(null);
        stderrStream.push(null);
        child.emit('close', child.exitCode, child.signalCode);
      }
    } catch (error) { fail(error); }
  }, 50);
  return child;
}
