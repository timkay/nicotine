import { arrayBuffer, asBytes } from '../../data.js';
import { NodeError } from '../../errors.js';
import { host } from '../host.js';
import { arch as osArch } from './os.js';
import { register } from '../registry.js';
import { EventEmitter } from '../../events.js';
import { ProcessSignals } from '../../signals.js';

let exitCode = 0;
let cachedCwd;
let previousSigpipe;

function windowsErrorPath(path) {
  return path.startsWith('\\\\?\\UNC\\') ? '\\\\' + path.slice(8) :
    path.startsWith('\\\\?\\') ? path.slice(4) : path;
}

function windowsChdirError(code) {
  switch (code) {
    case 2: case 3: case 15: case 123: case 161: case 203: case 267:
      return ['ENOENT', -4058, 'no such file or directory'];
    case 5: case 1314:
      return ['EPERM', -4048, 'operation not permitted'];
    case 32: case 33:
      return ['EBUSY', -4082, 'resource busy or locked'];
    case 111: case 206:
      return ['ENAMETOOLONG', -4064, 'name too long'];
    default:
      return ['UNKNOWN', -4094, 'unknown error'];
  }
}

// API-selection target for packages that branch on Node's version. This is
// not the engine version or a claim that every API in this release exists.
export const version = 'v22.13.0';
export const versions = Object.freeze({node: version.slice(1), nicotine: nicotine.engineVersion});

export function emitWarning(value, type, code) {
  const options = type && typeof type === 'object' ? type : {type, code};
  let warning;
  if (value instanceof Error) warning = value;
  else {
    if (typeof value !== 'string') throw new TypeError('warning must be a string or Error');
    if (options.type !== undefined && typeof options.type !== 'string') throw new TypeError('warning type must be a string');
    if (options.code !== undefined && typeof options.code !== 'string') throw new TypeError('warning code must be a string');
    warning = new Error(value);
    warning.name = options.type || 'Warning';
    if (options.code !== undefined) warning.code = options.code;
    if (options.detail !== undefined) warning.detail = options.detail;
  }
  if (warning.name === 'DeprecationWarning' && process.noDeprecation) return;
  process.nextTick(() => {
    if (warning.name === 'DeprecationWarning' && process.throwDeprecation) throw warning;
    process.emit('warning', warning);
    if (env.NODE_NO_WARNINGS !== '1') {
      const label = warning.code ? '[' + warning.code + '] ' : '';
      host().write(label + warning.name + ': ' + warning.message + '\n' +
        (warning.detail ? warning.detail + '\n' : ''), 2);
    }
  });
}

function stream(fd) {
  const output = new EventEmitter();
  return Object.assign(output, {
    fd,
    _isStdio: true,
    write(chunk) {
      const io = host();
      if (typeof chunk === 'string') io.write(chunk, fd);
      else io.write(arrayBuffer(asBytes(chunk)), fd);
      return true;
    },
  });
}

export const env = new Proxy(Object.create(null), {
  get(_target, name) {
    if (typeof name !== 'string') return undefined;
    const value = host().environment(name);
    return value === null ? undefined : value;
  },
  set(_target, name, value) {
    host().setEnvironment(String(name), value === undefined || value === null ? null : String(value));
    return true;
  },
  deleteProperty(_target, name) {
    host().setEnvironment(String(name), null);
    return true;
  },
  has(_target, name) { return typeof name === 'string' && host().environment(name) !== null; },
  ownKeys() { return host().environments().map(entry => entry.slice(0, entry.indexOf('='))); },
  getOwnPropertyDescriptor(_target, name) {
    if (typeof name !== 'string') return undefined;
    const value = host().environment(name);
    if (value === null) return undefined;
    return {configurable: true, enumerable: true, writable: true, value};
  },
});

// performance.now is backed by the host's monotonic clock on every platform.
// Split before converting to BigInt to avoid multiplying a large uptime float.
function nanoseconds() {
  const milliseconds = performance.now();
  const seconds = Math.floor(milliseconds / 1000);
  return BigInt(seconds) * 1000000000n + BigInt(Math.floor((milliseconds - seconds * 1000) * 1000000));
}
export function hrtime(previous) {
  let value = nanoseconds();
  if (previous !== undefined) {
    if (!Array.isArray(previous) || previous.length !== 2 || !previous.every(Number.isInteger))
      throw new TypeError('hrtime requires a [seconds, nanoseconds] tuple');
    value -= BigInt(previous[0]) * 1000000000n + BigInt(previous[1]);
  }
  let seconds = value / 1000000000n, remainder = value % 1000000000n;
  if (remainder < 0n) { seconds--; remainder += 1000000000n; }
  return [Number(seconds), Number(remainder)];
}
hrtime.bigint = nanoseconds;

export const process = {
  emitWarning,
  hrtime,
  argv: [],
  execArgv: [],
  execPath: '',
  env,
  stdout: stream(1),
  stderr: stream(2),
  stdin: {fd: 0},
  version,
  versions,
  platform: nicotine.platform === 'macos' ? 'darwin' : nicotine.platform === 'windows' ? 'win32' : nicotine.platform,
  get arch() { return osArch(); },
  get pid() { return nicotine.platform === 'windows' ? host().kernel.u32.GetCurrentProcessId() : host().libc.getpid(); },
  get ppid() { return nicotine.platform === 'windows' ? 0 : host().libc.getppid(); },
  get exitCode() { return exitCode; },
  set exitCode(value) { exitCode = value; },
  cwd() {
    if (nicotine.platform !== 'windows') return host().cwd();
    return cachedCwd ??= host().cwd();
  },
  chdir(path) {
    if (nicotine.platform === 'windows') {
      if (typeof path !== 'string') {
        const error = new TypeError('The "directory" argument must be of type string');
        error.code = 'ERR_INVALID_ARG_TYPE';
        throw error;
      }
      const io = host(), previous = windowsErrorPath(io.cwd());
      try { io.chdir(path); cachedCwd = undefined; }
      catch (native) {
        // Win32 errors are not CRT errno values. Keep archive policy errors.
        if (native.windowsCode === undefined) throw native;
        const [code, errno, message] = windowsChdirError(native.windowsCode);
        const dest = windowsErrorPath(path);

        const error = new NodeError(code, message + ", chdir '" + previous + "' -> '" + dest + "'");
        error.errno = errno;
        error.syscall = 'chdir';
        error.path = previous;
        error.dest = dest;
        throw error;
      }
      return;
    }
    if (host().libc.chdir(path) !== 0) throw new NodeError(host().errno() === 2 ? 'ENOENT' : 'EIO', 'chdir ' + path);
  },
  kill(pid, signal = 'SIGTERM') {
    const target = Number(pid);
    if (!Number.isInteger(target) || target < -2147483648 || target > 2147483647)
      throw new NodeError('ERR_INVALID_ARG_TYPE', 'pid must be a 32-bit integer');
    const names = {SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGKILL: 9, SIGTERM: 15};
    const number = typeof signal === 'string' ? names[signal] : signal;
    if (!Number.isInteger(number) || number < 0 || number > 2147483647)
      throw new NodeError('ERR_UNKNOWN_SIGNAL', 'Unknown signal: ' + String(signal));
    if (nicotine.platform === 'windows') throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'process.kill on Windows');
    if (host().libc.kill(target, number) === 0) return true;
    const code = ({1: 'EPERM', 3: 'ESRCH', 22: 'EINVAL'})[host().errno()] || 'EIO';
    throw new NodeError(code, 'kill ' + code);
  },
  exit(code) {
    if (code !== undefined) exitCode = code;
    const status = Number(exitCode);
    host().exit(Number.isInteger(status) ? status : 1);
  },
  nextTick(fn, ...args) {
    if (typeof fn !== 'function') throw new TypeError('nextTick requires a function');
    Promise.resolve().then(() => fn(...args));
  },
};

Object.setPrototypeOf(process, EventEmitter.prototype);
EventEmitter.call(process);
let signals;
// Override registration rather than installing removable internal listeners.
for (const method of ['on', 'addListener', 'prependListener']) {
  process[method] = function (name, listener) {
    if (typeof listener !== 'function') throw new TypeError('The listener must be a function');
    // Windows subscriptions are ordinary events. Console termination keeps its
    // OS default; we do not enter QuickJS from a console-control thread.
    if (typeof name === 'string' && name.startsWith('SIG') && nicotine.platform !== 'windows') {
      signals ||= new ProcessSignals(host(), (event, number) => process.emit(event, number), nicotine.platform);
      signals.add(name);
    }
    return EventEmitter.prototype[method].call(this, name, listener);
  };
}
process.removeListener = function (name, listener) {
  EventEmitter.prototype.removeListener.call(this, name, listener);
  if (!this.listenerCount(name)) signals?.remove(name);
  return this;
};
process.off = process.removeListener;

export function pollSignals() { signals?.poll(); }
export function signalWaitLimit() { return signals?.active ? 100 : Infinity; }
export function closeSignals() {
  signals?.close();
  signals = undefined;
  if (previousSigpipe) {
    host().libc.sigaction(13, previousSigpipe, null);
    previousSigpipe = undefined;
  }
}

export function configureProcess(invocation) {
  cachedCwd = undefined;
  if (nicotine.platform !== 'windows') {
    // Node ignores SIGPIPE so broken pipes become EPIPE instead of terminating
    // the process. Restore the embedding host's disposition when Node exits.
    const action = new ArrayBuffer(256);
    if (host().libc.sigaction(13, null, action)) throw Error('Cannot inspect SIGPIPE');
    host().libc.ptr.signal(13, 1n);
    previousSigpipe = action;
  }
  process.argv = invocation.argv.slice();
  process.execArgv = invocation.execArgv.slice();
  process.execPath = invocation.execPath;
  exitCode = 0;
}

export default process;
register('process', process);
