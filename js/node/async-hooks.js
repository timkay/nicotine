// Async context snapshots are carried by the host's promise jobs. Timers and
// other host callbacks capture the same snapshot when they are registered.
function context() {
  if (typeof Native === 'undefined' || typeof Native.asyncContextGet !== 'function') throw new Error('Async context requires a newer Nicotine runtime');
  return Native.asyncContextGet();
}
function setContext(value) { Native.asyncContextSet(value); }

export class AsyncLocalStorage {
  constructor() { this.enabled = false; }
  disable() { this.enabled = false; }
  getStore() { return this.enabled ? context()?.get(this) : undefined; }
  enterWith(store) {
    this.enabled = true;
    const next = new Map(context() || []);
    next.set(this, store);
    setContext(next);
  }
  run(store, callback, ...args) {
    if (typeof callback !== 'function') throw new TypeError('callback must be a function');
    const previous = context();
    this.enterWith(store);
    try { return callback(...args); }
    finally { setContext(previous); }
  }
  exit(callback, ...args) {
    if (typeof callback !== 'function') throw new TypeError('callback must be a function');
    const previous = context();
    const next = new Map(previous || []);
    next.delete(this);
    setContext(next);
    try { return callback(...args); }
    finally { setContext(previous); }
  }
  static snapshot() {
    const captured = context();
    return (callback, ...args) => {
      const previous = context();
      setContext(captured);
      try { return callback(...args); }
      finally { setContext(previous); }
    };
  }
  static bind(callback) {
    if (typeof callback !== 'function') throw new TypeError('callback must be a function');
    const run = this.snapshot();
    return function (...args) { return run(() => callback.apply(this, args)); };
  }
}
let nextId = 1;
const root = {id: 0, trigger: 0, resource: {}};
let current = root;

export function executionAsyncId() { return current.id; }
export function triggerAsyncId() { return current.trigger; }
export function executionAsyncResource() { return current.resource; }

export class AsyncResource {
  constructor(type, options = {}) {
    if (typeof type !== 'string') throw new TypeError('Resource type must be a string');
    const trigger = typeof options === 'number' ? options : options.triggerAsyncId ?? current.id;
    if (!Number.isSafeInteger(trigger) || trigger < -1) throw new RangeError('Invalid triggerAsyncId');
    this.scope = {id: nextId++, trigger, resource: this};
    this.asyncContext = typeof Native !== 'undefined' && typeof Native.asyncContextGet === 'function' ? context() : undefined;
  }
  asyncId() { return this.scope.id; }
  triggerAsyncId() { return this.scope.trigger; }
  runInAsyncScope(fn, thisArg, ...args) {
    if (typeof fn !== 'function') throw new TypeError('Callback must be a function');
    const previous = current;
    const contextAvailable = typeof Native !== 'undefined' && typeof Native.asyncContextGet === 'function';
    const previousContext = contextAvailable ? context() : undefined;
    current = this.scope;
    if (contextAvailable) setContext(this.asyncContext);
    try { return Reflect.apply(fn, thisArg, args); }
    finally { current = previous; if (contextAvailable) setContext(previousContext); }
  }
  bind(fn, thisArg) {
    if (typeof fn !== 'function') throw new TypeError('Callback must be a function');
    const resource = this, fixedReceiver = arguments.length > 1;
    return function (...args) {
      return resource.runInAsyncScope(fn, fixedReceiver ? thisArg : this, ...args);
    };
  }
  emitDestroy() { return this; }
  static bind(fn, type, thisArg) {
    const resource = new AsyncResource(type || fn.name || 'bound-anonymous-fn');
    return arguments.length > 2 ? resource.bind(fn, thisArg) : resource.bind(fn);
  }
}

export default {AsyncLocalStorage, AsyncResource, executionAsyncId, triggerAsyncId, executionAsyncResource};
