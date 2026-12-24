function listenerFunction(listener) {
  if (typeof listener !== 'function') {
    const error = new TypeError('The listener must be a function');
    error.code = 'ERR_INVALID_ARG_TYPE';
    throw error;
  }
}

function listenerLimit(count) {
  if (typeof count !== 'number' || count < 0 || Number.isNaN(count)) {
    const error = new RangeError('The listener limit must be a nonnegative number');
    error.code = 'ERR_OUT_OF_RANGE';
    throw error;
  }
  return count;
}

export const captureRejectionSymbol = Symbol.for('nodejs.rejection');
export const errorMonitor = Symbol('events.errorMonitor');

// Node stream implementations also initialize inherited emitters with
// EventEmitter.call(this), so this constructor must remain callable.
export function EventEmitter() {
  if (this === undefined) return new EventEmitter();
  if (!this._events || !Object.prototype.hasOwnProperty.call(this, '_events')) {
    this._events = Object.create(null);
    this._eventsCount = 0;
  }
}

let defaultLimit = 10;
Object.defineProperty(EventEmitter, 'defaultMaxListeners', {
  enumerable: true,
  get: () => defaultLimit,
  set: count => { defaultLimit = listenerLimit(count); },
});

function add(emitter, name, listener, prepend) {
  listenerFunction(listener);
  if (!emitter._events) EventEmitter.call(emitter);
  if (emitter._events.newListener) emitter.emit('newListener', name, listener.listener || listener);
  let list = emitter._events[name];
  if (!list) { list = emitter._events[name] = []; emitter._eventsCount++; }
  // User code may inspect or assign Node's single-listener representation.
  if (typeof list === 'function') list = emitter._events[name] = [list];
  if (prepend) list.unshift(listener);
  else list.push(listener);
  const limit = emitter.getMaxListeners();
  if (limit > 0 && list.length > limit && !list.warned) {
    list.warned = true;
    const warning = new Error('Possible EventEmitter memory leak: ' + list.length + ' ' + String(name) + ' listeners');
    Object.assign(warning, {name: 'MaxListenersExceededWarning', emitter, type: name, count: list.length});
    if (globalThis.process?.emitWarning) globalThis.process.emitWarning(warning);
    else globalThis.console?.warn(warning.message);
  }
  return emitter;
}

function addOnce(emitter, name, listener, prepend) {
  listenerFunction(listener);
  let fired = false;
  function wrapped(...args) {
    if (fired) return;
    fired = true;
    emitter.removeListener(name, wrapped);
    return listener.apply(emitter, args);
  }
  wrapped.listener = listener;
  return prepend ? emitter.prependListener(name, wrapped) : emitter.on(name, wrapped);
}

EventEmitter.prototype.on = function (name, listener) { return add(this, name, listener, false); };
EventEmitter.prototype.addListener = EventEmitter.prototype.on;
EventEmitter.prototype.prependListener = function (name, listener) { return add(this, name, listener, true); };
EventEmitter.prototype.once = function (name, listener) { return addOnce(this, name, listener, false); };
EventEmitter.prototype.prependOnceListener = function (name, listener) { return addOnce(this, name, listener, true); };
EventEmitter.prototype.emit = function (name, ...args) {
  if (name === 'error' && this._events?.[errorMonitor]) this.emit(errorMonitor, ...args);
  const list = this._events?.[name];
  if (!list || (typeof list !== 'function' && !list.length)) {
    if (name === 'error') {
      if (args[0] instanceof Error) throw args[0];
      const error = new Error('Unhandled error: ' + String(args[0]));
      error.code = 'ERR_UNHANDLED_ERROR';
      error.context = args[0];
      throw error;
    }
    return false;
  }
  // Snapshotting preserves Node's mutation rules during an active emission.
  for (const listener of typeof list === 'function' ? [list] : [...list]) listener.apply(this, args);
  return true;
};
EventEmitter.prototype.removeListener = function (name, listener) {
  listenerFunction(listener);
  const list = this._events?.[name];
  if (!list) return this;
  const entries = typeof list === 'function' ? [list] : list;
  for (let index = entries.length - 1; index >= 0; index--) {
    const candidate = entries[index];
    if (candidate !== listener && candidate.listener !== listener) continue;
    entries.splice(index, 1);
    if (!entries.length) { delete this._events[name]; this._eventsCount--; }
    else this._events[name] = entries;
    if (this._events.removeListener) this.emit('removeListener', name, candidate.listener || candidate);
    break;
  }
  return this;
};
EventEmitter.prototype.off = EventEmitter.prototype.removeListener;
EventEmitter.prototype.removeAllListeners = function (name) {
  if (arguments.length === 0) {
    for (const key of this.eventNames()) if (key !== 'removeListener') this.removeAllListeners(key);
    this.removeAllListeners('removeListener');
  } else {
    for (const listener of this.rawListeners(name).reverse()) this.removeListener(name, listener);
  }
  return this;
};
EventEmitter.prototype.rawListeners = function (name) {
  const list = this._events?.[name];
  return !list ? [] : typeof list === 'function' ? [list] : [...list];
};
EventEmitter.prototype.listeners = function (name) { return this.rawListeners(name).map(listener => listener.listener || listener); };
EventEmitter.prototype.listenerCount = function (name, listener) {
  const list = this._events?.[name];
  if (!list) return 0;
  if (typeof list === 'function') return listener === undefined || list === listener || list.listener === listener ? 1 : 0;
  if (listener === undefined) return list.length;
  let count = 0;
  for (const item of list) if (item === listener || item.listener === listener) count++;
  return count;
};
EventEmitter.prototype.eventNames = function () { return Reflect.ownKeys(this._events || {}); };
EventEmitter.prototype.setMaxListeners = function (count) { this._maxListeners = listenerLimit(count); return this; };
EventEmitter.prototype.getMaxListeners = function () { return this._maxListeners ?? defaultLimit; };

export function listenerCount(emitter, name) { return emitter.listenerCount(name); }
export function getEventListeners(emitter, name) { return emitter.listeners(name); }
export function getMaxListeners(emitter) { return emitter.getMaxListeners(); }
export function setMaxListeners(count, ...emitters) {
  listenerLimit(count);
  if (!emitters.length) EventEmitter.defaultMaxListeners = count;
  else for (const emitter of emitters) emitter.setMaxListeners(count);
}
export function once(emitter, name, options = {}) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      emitter.removeListener(name, complete);
      if (name !== 'error') emitter.removeListener('error', failed);
      options.signal?.removeEventListener('abort', aborted);
    };
    const complete = (...args) => { cleanup(); resolve(args); };
    const failed = error => { cleanup(); reject(error); };
    const aborted = () => {
      const error = new Error('The operation was aborted');
      error.name = 'AbortError'; error.code = 'ABORT_ERR'; error.cause = options.signal.reason;
      failed(error);
    };
    if (options.signal?.aborted) { aborted(); return; }
    emitter.once(name, complete);
    if (name !== 'error') emitter.once('error', failed);
    options.signal?.addEventListener('abort', aborted, {once: true});
  });
}

Object.assign(EventEmitter, {EventEmitter, listenerCount, getEventListeners, getMaxListeners, setMaxListeners, once,
  captureRejectionSymbol, errorMonitor});
export default EventEmitter;
