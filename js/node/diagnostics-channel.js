const channels = new Map();

function validName(name) {
  if (typeof name !== 'string' && typeof name !== 'symbol') throw new TypeError('Channel name must be a string or symbol');
}
function validListener(listener) {
  if (typeof listener !== 'function') throw new TypeError('Subscriber must be a function');
}

export class Channel {
  constructor(name) {
    validName(name);
    this.name = name;
    this._subscribers = [];
  }
  get hasSubscribers() { return this._subscribers.length > 0; }
  subscribe(listener) { validListener(listener); this._subscribers.push(listener); }
  unsubscribe(listener) {
    validListener(listener);
    const index = this._subscribers.indexOf(listener);
    if (index < 0) return false;
    this._subscribers.splice(index, 1);
    return true;
  }
  publish(message) {
    for (const listener of this._subscribers.slice()) {
      try { listener(message, this.name); }
      catch (error) {
        // Diagnostics must not interrupt the operation being observed.
        // Surface observer failures on the next turn as uncaught exceptions.
        setTimeout(() => { throw error; }, 0);
      }
    }
  }
}

export function channel(name) {
  validName(name);
  let result = channels.get(name);
  if (!result) { result = new Channel(name); channels.set(name, result); }
  return result;
}
export function hasSubscribers(name) { validName(name); return channels.get(name)?.hasSubscribers || false; }
export function subscribe(name, listener) { channel(name).subscribe(listener); }
export function unsubscribe(name, listener) {
  validName(name); validListener(listener);
  return channels.get(name)?.unsubscribe(listener) || false;
}


export class TracingChannel {
  constructor(nameOrChannels) {
    for (const name of ['start', 'end', 'asyncStart', 'asyncEnd', 'error']) {
      const value = typeof nameOrChannels === 'string'
        ? channel('tracing:' + nameOrChannels + ':' + name) : nameOrChannels?.[name];
      if (!(value instanceof Channel)) throw new TypeError('Tracing channels must be Channel instances');
      this[name] = value;
    }
  }
  get hasSubscribers() {
    return ['start', 'end', 'asyncStart', 'asyncEnd', 'error'].some(name => this[name].hasSubscribers);
  }
  subscribe(subscribers) {
    for (const name of ['start', 'end', 'asyncStart', 'asyncEnd', 'error'])
      if (subscribers[name]) this[name].subscribe(subscribers[name]);
  }
  unsubscribe(subscribers) {
    for (const name of ['start', 'end', 'asyncStart', 'asyncEnd', 'error'])
      if (subscribers[name]) this[name].unsubscribe(subscribers[name]);
  }
  traceSync(fn, context = {}, thisArg, ...args) {
    this.start.publish(context);
    try { context.result = fn.apply(thisArg, args); return context.result; }
    catch (error) { context.error = error; this.error.publish(context); throw error; }
    finally { this.end.publish(context); }
  }
  tracePromise(fn, context = {}, thisArg, ...args) {
    this.start.publish(context);
    let result;
    try { result = fn.apply(thisArg, args); }
    catch (error) { context.error = error; this.error.publish(context); throw error; }
    finally { this.end.publish(context); }
    return Promise.resolve(result).then(value => {
      context.result = value;
      this.asyncStart.publish(context);
      this.asyncEnd.publish(context);
      return value;
    }, error => {
      context.error = error;
      this.error.publish(context);
      this.asyncStart.publish(context);
      this.asyncEnd.publish(context);
      throw error;
    });
  }
}
export function tracingChannel(nameOrChannels) { return new TracingChannel(nameOrChannels); }

export default {Channel, channel, hasSubscribers, subscribe, unsubscribe, TracingChannel, tracingChannel};
