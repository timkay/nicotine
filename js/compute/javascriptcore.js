import { ComputeEngine } from './engine.js';
import { libraries, cLibrary } from './adapter/adapter.js';

// JSTypedArrayType values from JavaScriptCore's public C API, not ABI bindings.
const arrayTypes = [Int8Array, Int16Array, Int32Array, Uint8Array, Uint8ClampedArray,
  Uint16Array, Uint32Array, Float32Array, Float64Array];
const arrayBufferType = 9, notTypedArray = 10;

export class JavaScriptCoreEngine extends ComputeEngine {
  constructor({library, maxTransferBytes = 64 * 1024 * 1024} = {}) {
    super('javascriptcore');
    this.libraries = library ? [library] : libraries;
    if (!Number.isSafeInteger(maxTransferBytes) || maxTransferBytes < 1)
      throw new Error('maxTransferBytes must be a positive integer');
    this.maxTransferBytes = maxTransferBytes;
  }

  open() {
    const failures = [];
    for (const path of this.libraries) {
      try { return new Context(path, this.maxTransferBytes); }
      catch (error) { failures.push(path + ': ' + error.message); }
    }
    throw new Error(failures.join('; ') || 'No JavaScriptCore library configured on this OS');
  }

  async probe(workload) {
    const implementation = this.implementation(workload);
    const compatible = typeof implementation?.source === 'string' &&
      typeof implementation?.entry === 'string';
    try {
      const context = this.open();
      const library = context.path;
      context.dispose();
      return {available: true, compatible, library, jit: 'unknown',
        reason: compatible ? '' : 'No JavaScriptCore source and entry point'};
    } catch (error) {
      return {available: false, compatible, reason: error.message};
    }
  }

  async prepare(workload) {
    const implementation = this.implementation(workload);
    if (typeof implementation?.source !== 'string' || typeof implementation?.entry !== 'string')
      throw new Error('No JavaScriptCore source and entry point');
    const context = this.open();
    try {
      context.prepare(implementation);
      return context;
    } catch (error) {
      context.dispose();
      throw error;
    }
  }
}

// Each prepared task owns its context and protected function. No host native
// interface, filesystem, network, timers, or callbacks are injected into it.
class Context {
  constructor(path, maxBytes) {
    this.path = path;
    this.maxBytes = maxBytes;
    this.api = Native.library(path);
    this.memory = Native.library(cLibrary);
    this.exception = new BigUint64Array(1);
    this.context = this.api.ptr.JSGlobalContextCreate(null);
    if (Native.isNull(this.context)) throw new Error('Cannot create JavaScriptCore context');
    this.entry = null;
  }

  check(value) {
    const exception = this.exception[0];
    if (exception) {
      this.exception[0] = 0n;
      const message = this.api.ptr.JSValueToStringCopy(this.context, Native.pointer(exception), null);
      if (Native.isNull(message)) throw new Error('JavaScriptCore exception');
      try { throw new Error(this.readString(message)); }
      finally { this.api.void.JSStringRelease(message); }
    }
    return value;
  }

  size(value) {
    const size = Number(value);
    if (!Number.isSafeInteger(size) || size < 0 || size > this.maxBytes)
      throw new Error('Compute transfer exceeds ' + this.maxBytes + ' bytes');
    return size;
  }

  withString(text, action) {
    if (typeof text !== 'string' || text.includes('\0')) throw new Error('Invalid compute source/string');
    const string = this.api.ptr.JSStringCreateWithUTF8CString(text);
    if (Native.isNull(string)) throw new Error('Cannot create JavaScriptCore string');
    try { return action(string); }
    finally { this.api.void.JSStringRelease(string); }
  }

  readString(string) {
    const capacity = this.size(this.api.u64.JSStringGetMaximumUTF8CStringSize(string));
    const buffer = new ArrayBuffer(capacity);
    const length = this.api.u64.JSStringGetUTF8CString(string, buffer, BigInt(capacity));
    if (!length) throw new Error('Cannot read JavaScriptCore string');
    // memcpy's returned pointer is converted to UTF-8 by Nicotine's str thunk.
    return this.memory.str.memcpy(new ArrayBuffer(Number(length)), buffer, length);
  }

  prepare({source, entry, sourceURL = 'compute.js'}) {
    const api = this.api, context = this.context, exception = this.exception.buffer;
    this.withString(source, script => this.withString(sourceURL, url => {
      this.check(api.ptr.JSEvaluateScript(context, script, null, url, 1, exception));
    }));
    const global = api.ptr.JSContextGetGlobalObject(context);
    const fn = this.withString(entry, name =>
      this.check(api.ptr.JSObjectGetProperty(context, global, name, exception)));
    if (!api.u8.JSValueIsObject(context, fn) || !api.u8.JSObjectIsFunction(context, fn))
      throw new Error('Compute entry is not a function: ' + entry);
    api.void.JSValueProtect(context, fn);
    this.entry = fn;
  }

  input(value) {
    const api = this.api, context = this.context, exception = this.exception.buffer;
    const isBuffer = value instanceof ArrayBuffer;
    const type = arrayTypes.findIndex(Type => value instanceof Type);
    if (isBuffer || type >= 0) {
      const length = this.size(value.byteLength);
      const array = this.check(api.ptr.JSObjectMakeTypedArray(context,
        isBuffer ? 3 : type, BigInt(isBuffer ? length : value.length), exception));
      if (Native.isNull(array)) throw new Error('Cannot allocate compute buffer');
      api.void.JSValueProtect(context, array);
      try {
        if (length) {
          const source = isBuffer ? value : value.buffer;
          const offset = isBuffer ? 0 : value.byteOffset;
          const bytes = this.check(api.ptr.JSObjectGetTypedArrayBytesPtr(context, array, exception));
          this.memory.void.memcpy(bytes, Native.pointer(Native.address(source) + BigInt(offset)), BigInt(length));
        }
        return isBuffer ? this.check(api.ptr.JSObjectGetTypedArrayBuffer(context, array, exception)) : array;
      } finally { api.void.JSValueUnprotect(context, array); }
    }
    const json = JSON.stringify(value, (key, item) => {
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol' ||
          typeof item === 'bigint' || (typeof item === 'number' && !Number.isFinite(item)) ||
          item instanceof ArrayBuffer || ArrayBuffer.isView(item))
        throw new Error('Compute input must be JSON data or a top-level numeric buffer');
      return item;
    });
    this.size(json.length * 3 + 1); // Conservative UTF-8 capacity bound.
    const result = this.withString(json, string => api.ptr.JSValueMakeFromJSONString(context, string));
    if (Native.isNull(result)) throw new Error('Invalid JSON compute input');
    return result;
  }

  output(value) {
    const api = this.api, context = this.context, exception = this.exception.buffer;
    const type = this.check(api.JSValueGetTypedArrayType(context, value, exception));
    if (type !== notTypedArray) {
      if (type !== arrayBufferType && !arrayTypes[type]) throw new Error('Unsupported compute array type');
      const isBuffer = type === arrayBufferType;
      const length = this.size(this.check(isBuffer ?
        api.u64.JSObjectGetArrayBufferByteLength(context, value, exception) :
        api.u64.JSObjectGetTypedArrayByteLength(context, value, exception)));
      const buffer = new ArrayBuffer(length);
      if (length) {
        const offset = isBuffer ? 0n : this.check(api.u64.JSObjectGetTypedArrayByteOffset(context, value, exception));
        const bytes = this.check(isBuffer ? api.ptr.JSObjectGetArrayBufferBytesPtr(context, value, exception) :
          api.ptr.JSObjectGetTypedArrayBytesPtr(context, value, exception));
        // JSC exposes the backing store's base, so a subarray needs its offset.
        this.memory.void.memcpy(buffer, Native.pointer(Native.address(bytes) + offset), BigInt(length));
      }
      return isBuffer ? buffer : new arrayTypes[type](buffer);
    }
    if (api.u8.JSValueIsObject(context, value)) {
      const then = this.withString('then', name =>
        this.check(api.ptr.JSObjectGetProperty(context, value, name, exception)));
      if (api.u8.JSValueIsObject(context, then) && api.u8.JSObjectIsFunction(context, then))
        throw new Error('JavaScriptCore compute functions must return synchronously');
    }
    const string = this.check(api.ptr.JSValueCreateJSONString(context, value, 0, exception));
    if (Native.isNull(string)) throw new Error('Compute output is not JSON serializable');
    try { return JSON.parse(this.readString(string)); }
    finally { api.void.JSStringRelease(string); }
  }

  run(input) {
    if (!this.context) throw new Error('Compute task is disposed');
    const api = this.api, context = this.context;
    const argument = this.input(input);
    api.void.JSValueProtect(context, argument);
    try {
      const args = new BigUint64Array([Native.address(argument)]);
      const result = this.check(api.ptr.JSObjectCallAsFunction(context, this.entry, null,
        1n, args.buffer, this.exception.buffer));
      api.void.JSValueProtect(context, result);
      try { return this.output(result); }
      finally { api.void.JSValueUnprotect(context, result); }
    } finally { api.void.JSValueUnprotect(context, argument); }
  }

  dispose() {
    if (!this.context) return;
    if (this.entry) this.api.void.JSValueUnprotect(this.context, this.entry);
    this.api.void.JSGlobalContextRelease(this.context);
    this.context = null;
    this.entry = null;
  }
}
