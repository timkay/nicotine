import { EventEmitter } from './events.js';

// Callable for older packages that initialize subclasses with Stream.call(this).
export function Stream() { EventEmitter.call(this); }
Object.setPrototypeOf(Stream.prototype, EventEmitter.prototype);
Object.setPrototypeOf(Stream, EventEmitter);

Stream.prototype.pipe = function(destination, options = {}) {
  const source = this;
  let ended = false;
  function data(chunk) {
    if (destination.writable && destination.write(chunk) === false) source.pause?.();
  }
  function drain() { if (source.readable) source.resume?.(); }
  function end() {
    if (ended) return;
    ended = true;
    destination.end();
  }
  function close() {
    if (ended) return;
    ended = true;
    destination.destroy?.();
  }
  function error(failure) {
    cleanup();
    if (this.listenerCount('error') === 0) throw failure;
  }
  function cleanup() {
    source.removeListener('data', data);
    destination.removeListener('drain', drain);
    source.removeListener('end', end);
    source.removeListener('close', close);
    source.removeListener('error', error);
    destination.removeListener('error', error);
    source.removeListener('end', cleanup);
    source.removeListener('close', cleanup);
    destination.removeListener('close', cleanup);
  }
  source.on('data', data);
  destination.on('drain', drain);
  if (options.end !== false && !destination._isStdio) {
    source.on('end', end);
    source.on('close', close);
  }
  source.on('error', error);
  destination.on('error', error);
  source.on('end', cleanup);
  source.on('close', cleanup);
  destination.on('close', cleanup);
  destination.emit('pipe', source);
  return destination;
};
