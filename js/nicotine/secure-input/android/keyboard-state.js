import {Java} from '../../../jni/java.js';

// Platform objects use AtomicReference so each read has its own JNI wrapper.
// The sender worker shares the atomic generation and flags across runtimes.
const atomicReference = Java.type('java/util/concurrent/atomic/AtomicReference');
const atomicInteger = Java.type('java/util/concurrent/atomic/AtomicInteger');
const atomicBoolean = Java.type('java/util/concurrent/atomic/AtomicBoolean');
const references = ['adapter', 'hid', 'host', 'trying', 'sending', 'pendingReports', 'candidates'];

export class KeyboardState {
  constructor() {
    this.values = {pending:null, received:0n, shareError:null, pendingReturn:false,
      requested:false, registered:false, registering:false, focused:false,
      status:'Allow Bluetooth access, then choose a paired computer.', sendEnter:false,
      returnAfterSend:false, candidatesNeeded:false};
    this.refs = {};
    for (const name of references) this.refs[name] = atomicReference.constructor('()V')();
    this.generation = atomicInteger.constructor('(I)V')(0);
    this.busy = atomicBoolean.constructor('(Z)V')(false);
    this.closed = atomicBoolean.constructor('(Z)V')(false);
    const candidates = Java.type('java/util/ArrayList').constructor('()V')();
    try { this.set('candidates', candidates); } finally { Java.release(candidates); }
  }
  get(name) {
    if (this.refs[name]) return atomicReference.method('get', '()Ljava/lang/Object;')(this.refs[name]);
    if (name === 'typingGeneration') return atomicInteger.method('get', '()I')(this.generation);
    if (name === 'busy' || name === 'closed') return atomicBoolean.method('get', '()Z')(this[name]);
    return this.values[name];
  }
  set(name, value) {
    if (this.refs[name]) return atomicReference.method('set', '(Ljava/lang/Object;)V')(this.refs[name], value);
    if (name === 'typingGeneration') return atomicInteger.method('set', '(I)V')(this.generation, value);
    if (name === 'busy' || name === 'closed') return atomicBoolean.method('set', '(Z)V')(this[name], value);
    this.values[name] = value;
  }
  close() {
    for (const name of references) Java.release(this.refs[name]);
    Java.release(this.generation); Java.release(this.busy); Java.release(this.closed);
    this.values.pending = null;
  }
}

// Retain the call shape used by the adapter while fields move from Java to JS.
export const Keyboard = {
  field(name) { return (state, ...values) => values.length ? state.set(name, values[0]) : state.get(name); },
};
