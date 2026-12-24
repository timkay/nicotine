const token = Symbol('AbortSignal');

export class DOMException extends Error {
  constructor(message = '', name = 'Error') {
    super(message);
    this.name = name;
    this.code = name === 'AbortError' ? 20 : name === 'TimeoutError' ? 23 : 0;
  }
}

export class AbortSignal {
  #aborted = false;
  #reason;
  #listeners = [];
  constructor(key, initialize) {
    if (key !== token) throw new TypeError('Illegal constructor');
    this.onabort = null;
    initialize?.(reason => this.#abort(reason));
  }
  get aborted() { return this.#aborted; }
  get reason() { return this.#reason; }
  throwIfAborted() { if (this.#aborted) throw this.#reason; }
  addEventListener(type, callback, options = {}) {
    if (type !== 'abort' || callback === null || callback === undefined) return;
    if (typeof callback !== 'function' && typeof callback.handleEvent !== 'function')
      throw new TypeError('Event listener must be a function or handleEvent object');
    const capture = typeof options === 'boolean' ? options : !!options?.capture;
    if (!this.#listeners.some(item => item.callback === callback && item.capture === capture))
      this.#listeners.push({callback, capture, once: !!options?.once});
  }
  removeEventListener(type, callback, options = {}) {
    if (type !== 'abort') return;
    const capture = typeof options === 'boolean' ? options : !!options?.capture;
    this.#listeners = this.#listeners.filter(item => item.callback !== callback || item.capture !== capture);
  }
  #abort(reason = new DOMException('This operation was aborted', 'AbortError')) {
    if (this.#aborted) return;
    this.#aborted = true;
    this.#reason = reason;
    const event = {type: 'abort', target: this, currentTarget: this, defaultPrevented: false};
    const invoke = callback => {
      try {
        if (typeof callback === 'function') callback.call(this, event);
        else callback.handleEvent(event);
      } catch (error) {
        // One throwing listener must not prevent cancellation of other users.
        globalThis.setImmediate(() => { throw error; });
      }
    };
    for (const item of [...this.#listeners]) {
      if (!this.#listeners.includes(item)) continue;
      if (item.once) this.#listeners.splice(this.#listeners.indexOf(item), 1);
      invoke(item.callback);
    }
    if (typeof this.onabort === 'function') invoke(this.onabort);
  }
  static abort(reason) {
    const signal = new AbortSignal(token);
    signal.#abort(reason);
    return signal;
  }
  static timeout(delay) {
    if (typeof delay !== 'number') throw new TypeError('delay must be a number');
    if (!Number.isSafeInteger(delay) || delay < 0) throw new RangeError('delay must be a nonnegative safe integer');
    const signal = new AbortSignal(token);
    globalThis.setTimeout(() => signal.#abort(new DOMException('The operation timed out', 'TimeoutError')), delay).unref();
    return signal;
  }
  static any(signals) {
    if (!Array.isArray(signals) || signals.some(signal => !(signal instanceof AbortSignal)))
      throw new TypeError('signals must be an array of AbortSignals');
    const controller = new AbortController();
    const listeners = [];
    for (const signal of signals) {
      if (signal.aborted) { controller.abort(signal.reason); break; }
      const aborted = () => controller.abort(signal.reason);
      listeners.push({signal, aborted});
      signal.addEventListener('abort', aborted, {once: true});
    }
    const cleanup = () => {
      for (const {signal, aborted} of listeners) signal.removeEventListener('abort', aborted);
      listeners.length = 0;
    };
    if (controller.signal.aborted) cleanup();
    else controller.signal.addEventListener('abort', cleanup, {once: true});
    return controller.signal;
  }
}

export class AbortController {
  #signal;
  #abort;
  constructor() { this.#signal = new AbortSignal(token, abort => { this.#abort = abort; }); }
  get signal() { return this.#signal; }
  abort(reason) { this.#abort(reason); }
}
