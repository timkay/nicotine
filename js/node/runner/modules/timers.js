import { networkLoop } from '../../../network/loop.js';
import { host } from '../host.js';
import { NodeError } from '../../errors.js';
import { register } from '../registry.js';
import { emitWarning, pollSignals, signalWaitLimit } from './process.js';

const pending = new Map();
const immediates = new Map();
let nextId = 1;

function milliseconds(delay) {
  const duration = +delay;
  if (duration > 2147483647) {
    emitWarning(`${duration} does not fit into a 32-bit signed integer.\nTimeout duration was set to 1.`, 'TimeoutOverflowWarning');
    return 1;
  }
  return duration >= 1 ? Math.trunc(duration) : 1;
}

class Timer {
  constructor(fn, delay, args, interval, immediate = false) {
    if (typeof fn !== 'function') throw new NodeError('ERR_INVALID_ARG_TYPE', 'timer callback must be a function');
    this.id = nextId++;
    this.fn = fn;
    this.asyncContext = Native.asyncContextGet?.();
    this.args = args;
    this.delay = immediate ? 0 : milliseconds(delay);
    this.interval = interval;
    this.immediate = immediate;
    this.referenced = true;
    this.refresh();
  }
  refresh() {
    if (!this.fn) return this;
    this.at = performance.now() + this.delay;
    (this.immediate ? immediates : pending).set(this.id, this);
    return this;
  }
  ref() { this.referenced = true; return this; }
  unref() { this.referenced = false; return this; }
  hasRef() { return this.referenced; }
  close() {
    this.fn = null;
    (this.immediate ? immediates : pending).delete(this.id);
    return this;
  }
  [Symbol.toPrimitive]() { return this.id; }
}

export function setTimeout(fn, ms, ...args) { return new Timer(fn, ms, args, false); }
export function setInterval(fn, ms, ...args) { return new Timer(fn, ms, args, true); }
export function setImmediate(fn, ...args) { return new Timer(fn, 0, args, false, true); }
export function clearTimeout(handle) {
  if (handle instanceof Timer) {
    if (!handle.immediate) handle.close();
  } else if (typeof handle === 'number') {
    pending.get(handle)?.close();
  } else if (typeof handle === 'string') {
    const id = Number(handle);
    if (String(id) === handle) pending.get(id)?.close();
  }
}
export const clearInterval = clearTimeout;
export function clearImmediate(handle) {
  if (handle instanceof Timer && handle.immediate) handle.close();
}

function invokeTimer(timer) {
  const previous = Native.asyncContextGet?.();
  Native.asyncContextSet?.(timer.asyncContext);
  try { timer.fn.apply(timer, timer.args); }
  finally { Native.asyncContextSet?.(previous); }
}

export async function drainTimers(io = host(), moduleSettled = () => true) {
  for (;;) {
    // Promise completion can close sockets and cancel deadlines. Drain ready
    // jobs before deciding whether to sleep or keep the process alive.
    Native.pump();
    pollSignals();
    const network = networkLoop();
    const live = [...pending.values()];
    const ready = [...immediates.values()];
    let referenced = ready.some(timer => timer.referenced);
    let earliest = Infinity;
    for (const timer of live) {
      referenced ||= timer.referenced;
      earliest = Math.min(earliest, timer.at);
    }
    if (!referenced && !network.referenced && moduleSettled()) return;
    const wait = ready.length ? 0 : Math.min(signalWaitLimit(), Math.max(0, earliest - performance.now()));
    if (network.active) network.poll(Math.min(Math.ceil(wait), 1000));
    else if (wait > 0) io.sleepMicroseconds(Math.min(Math.round(wait * 1000), moduleSettled() ? 0x7fffffff : 1000));
    pollSignals();
    const now = performance.now();
    for (const timer of live) {
      if (!pending.has(timer.id) || timer.at > now) continue;
      if (timer.interval) timer.at = performance.now() + timer.delay;
      else pending.delete(timer.id);
      invokeTimer(timer);
    }
    // An immediate queued by an immediate waits for the next event-loop turn.
    for (const timer of ready) {
      if (!immediates.delete(timer.id)) continue;
      invokeTimer(timer);
    }
    await Promise.resolve();
  }
}

const api = {setTimeout, setInterval, setImmediate, clearTimeout, clearInterval, clearImmediate};
export default api;
register('timers', api);
