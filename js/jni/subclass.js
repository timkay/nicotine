import {Java, bindClass} from './java.js';
import {reflectSubclass} from './subclass-reflection.js';
import {subclassDex} from './dex.js';

const classes = new Map();
const instances = new WeakMap();
let serial = 0;

function sha1(data) {
  const digestType = Java.type('java/security/MessageDigest');
  const digest = digestType.staticMethod('getInstance','(Ljava/lang/String;)Ljava/security/MessageDigest;')('SHA-1');
  const input = Java.array('[B', [...data]);
  let output;
  try {
    output = digestType.method('digest','([B)[B')(digest, input);
    return Uint8Array.from(Java.elements('[B', output), value => value & 255);
  } finally { if (output) Java.release(output); Java.release(input); Java.release(digest); }
}

function compatible(type, value) {
  if (type === 'J') return typeof value === 'bigint';
  if (type === 'Z') return typeof value === 'boolean';
  if ('BCSIFD'.includes(type)) return typeof value === 'number';
  if (type[0] === 'L' || type[0] === '[')
    return value === null || typeof value === 'object' || type === 'Ljava/lang/String;' && typeof value === 'string';
  return false;
}

function constructorFor(constructors, args) {
  const matches = constructors.filter(candidate => candidate.args.length === args.length &&
    candidate.args.every((type, index) => compatible(type, args[index])));
  if (matches.length !== 1) throw Error(matches.length ? 'Ambiguous Java parent constructor' : 'No matching Java parent constructor');
  return matches[0];
}

function generatedClass(parent, names, asynchronous) {
  const key = JSON.stringify([parent, [...names].sort(), asynchronous]);
  if (classes.has(key)) return classes.get(key);
  const shape = reflectSubclass(parent, names);
  const result = loadSubclass({...shape, asynchronous});
  classes.set(key, result);
  return result;
}

export function loadSubclass(shape) {
  const binaryName = 'org.nicotine.generated.Callback' + (++serial);
  const className = 'L' + binaryName.replaceAll('.', '/') + ';';
  const dex = subclassDex({...shape, className}, sha1);
  const payload = Java.array('[B', [...dex]);
  const byteBufferType = Java.type('java/nio/ByteBuffer');
  const buffer = byteBufferType.staticMethod('wrap','([B)Ljava/nio/ByteBuffer;')(payload);
  const classType = Java.type('java/lang/Class');
  const parentLoader = classType.method('getClassLoader','()Ljava/lang/ClassLoader;')
    (Java.type('org/nicotine/runtime/Bridge').reference);
  const loaderType = Java.type('dalvik/system/InMemoryDexClassLoader');
  let loader, reference;
  try {
    loader = loaderType.constructor('(Ljava/nio/ByteBuffer;Ljava/lang/ClassLoader;)V')(buffer, parentLoader);
    reference = Java.type('java/lang/ClassLoader').method('loadClass','(Ljava/lang/String;)Ljava/lang/Class;')(loader, binaryName);
    const result = {type:bindClass(reference), loader, constructors:shape.constructors};
    return result;
  } catch (error) {
    if (reference) Java.release(reference);
    if (loader) Java.release(loader);
    throw error;
  } finally { if (parentLoader) Java.release(parentLoader); Java.release(buffer); Java.release(payload); }
}

export function createSubclass(parent, handlers, arguments_, executor = null) {
  if (typeof parent !== 'string' || !handlers || typeof handlers !== 'object')
    throw TypeError('Java.subclass requires a parent class and callback object');
  const names = Object.keys(handlers);
  if (!names.length || names.some(name => typeof handlers[name] !== 'function'))
    throw TypeError('Java subclass callbacks must be functions');
  const asynchronous = executor !== null;
  const generated = generatedClass(parent, names, asynchronous);
  const constructor = constructorFor(generated.constructors, arguments_);
  const token = Java.callback((name, ...args) => handlers[name](...args));
  try {
    if (asynchronous) Java.type('org/nicotine/runtime/Bridge').staticMethod('registerAsync','(JLjava/util/concurrent/Executor;)V')(token,executor);
    const signature = '(J' + constructor.args.join('') + ')V';
    const instance = generated.type.constructor(signature)(token, ...arguments_);
    instances.set(instance, {token, asynchronous, callbackField:generated.type.field('callback', 'J')});
    return instance;
  } catch (error) {
    if (asynchronous) Java.type('org/nicotine/runtime/Bridge').staticMethod('unregisterAsync','(J)V')(token);
    Java.releaseCallback(token); throw error;
  }
}

export function releaseSubclass(instance) {
  if (!instance || typeof instance !== 'object') return;
  const callback = instances.get(instance);
  if (callback !== undefined) {
    callback.callbackField(instance, 0n);
    instances.delete(instance);
    if (callback.asynchronous) Java.type('org/nicotine/runtime/Bridge').staticMethod('unregisterAsync','(J)V')(callback.token);
    Java.releaseCallback(callback.token);
  }
}
