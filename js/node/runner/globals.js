import { installErrorStack } from '../error-stack.js';
import { AbortController, AbortSignal, DOMException } from '../abort.js';
import { URLSearchParams } from '../url-search-params.js';
import { Blob, File } from '../blob.js';
import { host } from './host.js';
import { Buffer } from '../buffer.js';
import { bindCwd } from './modules/path.js';
import { configureProcess, process } from './modules/process.js';
import { clearImmediate, clearInterval, clearTimeout, drainTimers, setImmediate, setInterval, setTimeout } from './modules/timers.js';
import { URL } from './modules/url.js';
import { inspect } from './modules/util.js';
import { initModulePaths } from './module-paths.js';
import { fetch, Headers, Response } from './fetch.js';
import { TextEncoder, TextDecoder } from '../text-codec.js';
import { DecompressionStream } from './decompression-stream.js';

export function install(invocation) {
  installErrorStack();
  initModulePaths();
  // Node exposes these well-known disposal symbols even on engines that do
  // not yet implement explicit resource management syntax.
  for (const [name, key] of [['dispose', 'nodejs.dispose'], ['asyncDispose', 'nodejs.asyncDispose']]) {
    if (Symbol[name] === undefined) Object.defineProperty(Symbol, name, {value: Symbol.for(key)});
  }
  if (!Array.prototype.toSorted) Object.defineProperty(Array.prototype, 'toSorted', {
    configurable: true, writable: true,
    value(compare) {
      if (this == null) throw new TypeError('Array.prototype.toSorted called on null or undefined');
      if (compare !== undefined && typeof compare !== 'function') throw new TypeError('Comparator must be a function');
      const source = Object(this);
      const length = Math.min(Math.max(Math.trunc(Number(source.length)) || 0, 0), Number.MAX_SAFE_INTEGER);
      if (length > 0xffffffff) throw new RangeError('Invalid array length');
      // Indexed reads materialize holes as undefined, as toSorted specifies.
      const copy = Array.from({length}, (_, index) => source[index]);
      return copy.sort(compare);
    }
  });
  bindCwd(() => process.cwd(), name => process.env[name]);
  configureProcess(invocation);
  const format = value => typeof value === 'string' ? value : inspect(value);
  // Modules can probe optional Intl methods even on hosts built without ICU.
  globalThis.Intl ??= {};
  globalThis.Buffer = Buffer;
  globalThis.AbortController = AbortController;
  globalThis.AbortSignal = AbortSignal;
  globalThis.DOMException = DOMException;
  globalThis.Blob = Blob;
  globalThis.File = File;
  globalThis.TextEncoder = TextEncoder;
  globalThis.TextDecoder = TextDecoder;
  globalThis.URL = URL;
  globalThis.URLSearchParams = URLSearchParams;
  globalThis.fetch = fetch;
  globalThis.Headers = Headers;
  globalThis.Response = Response;
  globalThis.DecompressionStream = DecompressionStream;
  globalThis.process = process;
  globalThis.global = globalThis;
  globalThis.setTimeout = setTimeout;
  globalThis.clearTimeout = clearTimeout;
  globalThis.setInterval = setInterval;
  globalThis.clearInterval = clearInterval;
  globalThis.setImmediate = setImmediate;
  globalThis.clearImmediate = clearImmediate;
  globalThis.queueMicrotask = callback => {
    if (typeof callback !== 'function') throw new TypeError('queueMicrotask requires a function');
    Promise.resolve().then(callback);
  };
  globalThis.console = {
    log(...args) { host().print(args.map(format).join(' ')); },
    error(...args) { host().error(args.map(format).join(' ')); },
    warn(...args) { this.error(...args); },
    info(...args) { this.log(...args); },
  };
}

export { drainTimers };
