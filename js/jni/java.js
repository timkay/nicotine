// Explicit JVM descriptors select overloads. Lookup happens once per binding.
// JNI owns global references; Java.release() can shorten a reference's lifetime.
import {createSubclass, releaseSubclass} from './subclass.js';

const bridge = globalThis.__jni;
if (!bridge) throw Error('This Nicotine engine has no Java VM');
const classes = new Map();
function classBinding(reference) {
  const bindings = new Map();
  const bind = (kind, member, signature, isStatic = false) => {
    const key = JSON.stringify([kind, member, signature, isStatic]);
    if (!bindings.has(key)) bindings.set(key, bridge.bind(reference, member, signature, kind, isStatic));
    return bindings.get(key);
  };
  return Object.freeze({reference,
    constructor: signature => bind('constructor', '<init>', signature),
    method: (member, signature) => bind('method', member, signature),
    staticMethod: (member, signature) => bind('method', member, signature, true),
    field: (member, signature) => bind('field', member, signature),
    staticField: (member, signature) => bind('field', member, signature, true),
  });
}
export const bindClass = classBinding;

export const Java = Object.freeze({
  host: bridge.host,
  type(name) {
    if (!classes.has(name)) {
      classes.set(name, classBinding(bridge.findClass(name)));
    }
    return classes.get(name);
  },
  array: bridge.array,
  elements: bridge.elements,
  release(reference) { releaseSubclass(reference); bridge.release(reference); },
  callback: bridge.callback,
  releaseCallback: bridge.releaseCallback,
  collect: bridge.collect,
  subclass(parent, handlers, ...arguments_) { return createSubclass(parent, handlers, arguments_); },
  subclassAsync(parent, executor, handlers, ...arguments_) {
    if (!executor) throw TypeError('Asynchronous Java callbacks require an owner-thread executor');
    return createSubclass(parent, handlers, arguments_, executor);
  },
  proxy(interfaces, handler) {
    const token = bridge.callback(handler);
    const types = bridge.array('[Ljava/lang/Class;', interfaces.map(name => Java.type(name).reference));
    try {
      const object = Java.type('org/nicotine/runtime/Bridge')
        .staticMethod('proxy', '([Ljava/lang/Class;J)Ljava/lang/Object;')(types, token);
      let closed = false;
      return {object, close() {
        if (closed) return;
        closed = true;
        bridge.releaseCallback(token);
        bridge.release(object);
      }};
    } catch (error) {
      bridge.releaseCallback(token);
      throw error;
    } finally { bridge.release(types); }
  },
});
