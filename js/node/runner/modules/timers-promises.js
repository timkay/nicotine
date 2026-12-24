import * as timers from './timers.js';
import { NodeError } from '../../errors.js';
import { register } from '../registry.js';

function settings(options) {
  if (options === null || typeof options !== 'object')
    throw new NodeError('ERR_INVALID_ARG_TYPE', 'options must be an object');
  const {signal, ref = true} = options;
  if (typeof ref !== 'boolean')
    throw new NodeError('ERR_INVALID_ARG_TYPE', 'options.ref must be a boolean');
  if (signal !== undefined && (!signal || typeof signal.aborted !== 'boolean' ||
      typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function'))
    throw new NodeError('ERR_INVALID_ARG_TYPE', 'options.signal must be an AbortSignal');
  return {signal, ref};
}

function abortError(signal) {
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  error.code = 'ABORT_ERR';
  error.cause = signal.reason;
  return error;
}

function once(schedule, cancel, value, options) {
  return new Promise((resolve, reject) => {
    const {signal, ref} = settings(options);
    if (signal?.aborted) { reject(abortError(signal)); return; }
    let timer;
    const cleanup = () => {
      cancel(timer);
      signal?.removeEventListener('abort', aborted);
    };
    const aborted = () => { cleanup(); reject(abortError(signal)); };
    timer = schedule(() => { cleanup(); resolve(value); });
    if (!ref) timer.unref();
    signal?.addEventListener('abort', aborted, {once: true});
  });
}

export function setTimeout(delay = 1, value, options = {}) {
  return once(callback => timers.setTimeout(callback, delay), timers.clearTimeout, value, options);
}

export function setImmediate(value, options = {}) {
  return once(callback => timers.setImmediate(callback), timers.clearImmediate, value, options);
}

// Own cleanup in return() rather than relying on asynchronous generator
// finalization: callers must release the interval before leaving for-await.
export function setInterval(delay = 1, value, options = {}) {
  let started = false, closed = false, failure, timer, signal;
  let available = 0;
  const waiting = [];
  const cleanup = () => {
    timers.clearInterval(timer);
    signal?.removeEventListener('abort', aborted);
  };
  const finish = () => {
    closed = true;
    available = 0;
    cleanup();
    for (const item of waiting.splice(0)) item.resolve({value: undefined, done: true});
  };
  const aborted = () => {
    const error = abortError(signal);
    if (waiting.length) waiting.shift().reject(error);
    else failure = error;
    finish();
  };
  const start = () => {
    const settings_ = settings(options);
    const duration = +delay;
    signal = settings_.signal;
    if (signal?.aborted) throw abortError(signal);
    timer = timers.setInterval(() => {
      if (waiting.length) waiting.shift().resolve({value, done: false});
      else available++;
    }, duration);
    if (!settings_.ref) timer.unref();
    signal?.addEventListener('abort', aborted, {once: true});
  };
  return {
    next() {
      if (failure) { const error = failure; failure = undefined; return Promise.reject(error); }
      if (closed) return Promise.resolve({value: undefined, done: true});
      if (!started) {
        started = true;
        try { start(); }
        catch (error) { finish(); return Promise.reject(error); }
      }
      if (available > 0) { available--; return Promise.resolve({value, done: false}); }
      return new Promise((resolve, reject) => { waiting.push({resolve, reject}); });
    },
    return(value) {
      failure = undefined;
      finish();
      return Promise.resolve({value, done: true});
    },
    throw(error) {
      failure = undefined;
      finish();
      return Promise.reject(error);
    },
    [Symbol.asyncIterator]() { return this; },
  };
}

export const scheduler = {
  wait(delay, options) { return setTimeout(delay, undefined, options); },
  yield() { return setImmediate(); },
};

const api = {setTimeout, setImmediate, setInterval, scheduler};
export default api;
register('timers/promises', api);
