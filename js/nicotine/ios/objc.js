import { errorDescription } from '../error-description.js';
// Shared application component: Objective-C objects, ABI structs and blocks.
// All UIKit policy remains in the consumers. Nothing is added to the C engine.
export class UIKit {
  constructor(onError) {
    this.onError = onError;
    this.runtime = Native.library('/usr/lib/libobjc.A.dylib');
    this.system = Native.library('/usr/lib/libSystem.B.dylib');
    this.classes = new Map();
    this.frameworks = new Map();
    this.library = this.framework('UIKit');
    this.owned = [];
    this.blocks = new Set();
    this.deferred = [];
    this.blockCalls = new Map();
    this.serial = 0;
    this.host = this.object(this.klass('NicotineIOSHost').ptr.sharedHost());
    this.ownerCallback = Native.callback.returns('i32')(0, phase => {
      if (this.retirementFailed) return 0;
      try {
        if (phase === 1) this.retire();
        else this.idle();
        if (phase === 1) return 1;
        return this.deferred.length === 0 && this.blocks.size === 0 ? 1 : 0;
      } catch (error) { this.retirementFailed = true; console.error(errorDescription(error)); return 0; }
    });
    this.host.void['registerOwner:'](this.ownerCallback);
    const cpu = new Int32Array(1), size = new BigUint64Array([4n]);
    if (this.system.sysctlbyname('hw.cputype', cpu.buffer, size.buffer, null, 0n)) throw Error('Cannot identify UIKit struct ABI');
    this.intel = cpu[0] === 0x1000007;
  }
  framework(name) {
    const existing = this.frameworks.get(name);
    if (existing) return existing.library;
    const path = `/System/Library/Frameworks/${name}.framework/${name}`;
    // Native.library resolves lazily. Objective-C class/protocol lookup needs
    // the framework registered before any of its C functions are called.
    const library = Native.library(path);
    const handle = this.system.ptr.dlopen(path, 2);
    if (Native.isNull(handle)) throw Error('Cannot load ' + name);
    this.frameworks.set(name, {library, handle});
    return library;
  }
  object(handle) { const object = Native.objc(handle); Object.defineProperty(object, 'handle', {value: handle}); return object; }
  own(handle) { const object = this.object(handle); this.owned.push(object); return object; }
  klass(name) {
    if (!this.classes.has(name)) {
      const pointer = this.runtime.ptr.objc_getClass(name);
      if (Native.isNull(pointer)) throw Error('Missing Objective-C class: ' + name);
      this.classes.set(name, this.object(pointer));
    }
    return this.classes.get(name);
  }
  create(name) { return this.own(this.klass(name).ptr.new()); }
  string(text) { return this.klass('NSString').ptr['stringWithUTF8String:'](text); }
  text(pointer) { return Native.isNull(pointer) ? '' : this.object(pointer).str.UTF8String(); }
  selector(name) { return this.runtime.ptr.sel_registerName(name); }
  constant(name) {
    const symbol = this.system.ptr.dlsym(-2n, name);
    if (Native.isNull(symbol)) throw Error('Missing Apple constant: ' + name);
    const slot = new BigUint64Array(1);
    this.system.void.memcpy(slot.buffer, symbol, 8n);
    return Native.pointer(slot[0]);
  }
  rectangle(x, y, width, height) { return Native.struct([['f64', 'f64'], ['f64', 'f64']], new Float64Array([x, y, width, height]).buffer); }
  rect(object, selector = 'bounds') {
    if (!this.intel) return object[selector].returns([['f64', 'f64'], ['f64', 'f64']])();
    const bytes = new ArrayBuffer(32);
    this.runtime.void.objc_msgSend_stret(bytes, object.handle, this.selector(selector));
    return bytes;
  }
  array(objects) {
    const handles = new BigUint64Array(objects.map(object => Native.address(object.handle ?? object)));
    return this.klass('NSArray').ptr['arrayWithObjects:count:'](handles.buffer, BigInt(handles.length));
  }
  subclass(parent, prefix, configure, protocols = [], className) {
    const name = className ?? 'NicotineIOS' + prefix + (++this.serial) + '_' + Date.now();
    const handle = this.runtime.ptr.objc_allocateClassPair(this.klass(parent).handle, name, 0n);
    if (Native.isNull(handle)) throw Error('Cannot create UIKit class: ' + prefix);
    for (const name of protocols) {
      const protocol = this.runtime.ptr.objc_getProtocol(name);
      // Some delegate-only protocols have no runtime metadata in a minimal
      // host. UIKit dispatches their implemented selectors without it.
      if (!Native.isNull(protocol)) this.runtime.u8.class_addProtocol(handle, protocol);
    }
    try {
      configure(handle);
      if (!this.host.u8['registerClass:'](handle)) throw Error('Cannot track UIKit class lifetime: ' + prefix);
    } catch (error) {
      this.runtime.void.objc_disposeClassPair(handle);
      throw error;
    }
    this.runtime.void.objc_registerClassPair(handle);
    const type = this.object(handle);
    Object.defineProperty(type, 'className', {value: name});
    return type;
  }
  method(type, name, result, examples, encoding, handler) {
    const fallback = result === 'ptr' ? null : result === 'void' ? undefined : ['i64', 'u64'].includes(result) ? 0n : 0;
    const callback = Native.callback.returns(result)(null, null, ...examples, (...args) => {
      if (this.retiring) return fallback;
      try { return handler(...args); }
      catch (error) { this.onError(error); return fallback; }
    });
    if (!this.runtime.u8.class_addMethod(type, this.selector(name), callback, encoding)) throw Error('Cannot install UIKit callback: ' + name);
  }
  constrain(anchor, other, constant = 0.0) {
    const constraint = this.object(anchor.ptr['constraintEqualToAnchor:constant:'](other.handle, constant));
    constraint.void['setActive:'](Native.u8(1));
  }
  height(view, height) {
    this.object(this.object(view.ptr.heightAnchor()).ptr['constraintEqualToConstant:'](height)).void['setActive:'](Native.u8(1));
  }
  // Native descriptor/copy/dispose bookkeeping survives foreign-thread release.
  // The host keeps this context until every actual block owner has released it.
  block(result, examples, handler) {
    const invoke = Native.callback.returns(result)(null, ...examples, (...args) => {
      if (this.retiring) return;
      try { return handler(...args.slice(1)); } catch (error) { this.onError(error); }
    });
    const token = this.own(this.host.ptr['newBlockWithInvoke:'](invoke));
    const block = {token, invoke, handle: token.ptr.block()};
    this.blocks.add(block);
    return block;
  }
  invokeBlock(pointer, result, ...args) {
    const bytes = new BigUint64Array(4);
    this.system.void.memcpy(bytes.buffer, pointer, 32n);
    const key = bytes[2].toString() + ':' + result;
    if (!this.blockCalls.has(key)) this.blockCalls.set(key, Native.function(Native.pointer(bytes[2])).returns(result));
    return this.blockCalls.get(key)(pointer, ...args);
  }
  releaseBlock(block) {
    if (block.released) return;
    block.released = true;
    this.deferred.push(() => block.token.void.releaseOwner());
  }
  idle() {
    Native.pump();
    for (const task of this.deferred.splice(0)) task();
    for (const block of this.blocks) if (!block.token.u8.isAlive()) this.blocks.delete(block);
  }
  releaseOwned() { for (const object of this.owned.splice(0).reverse()) object.void.release(); }
  retire() {
    if (this.retiring) return;
    this.retiring = true;
    for (const block of this.blocks) this.releaseBlock(block);
    this.idle();
    this.releaseOwned();
    for (const {handle} of this.frameworks.values()) this.system.dlclose(handle);
    this.frameworks.clear();
  }
}
