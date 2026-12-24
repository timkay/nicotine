// QuickJS exposes stack locations as text, but not frame objects or receivers.
// Adapt the available locations for packages using V8's captureStackTrace API.
class CallSite {
  constructor(text) {
    this.text = text.trim().replace(/^at /, '');
    const named = /^(.*?) \((.*)\)$/.exec(this.text);
    this.name = named ? named[1] : null;
    const location = named ? named[2] : this.text;
    const position = /^(.*?):(\d+)(?::(\d+))?$/.exec(location);
    this.file = position ? position[1] : null;
    this.line = position ? Number(position[2]) : null;
    this.column = position?.[3] ? Number(position[3]) : null;
    this.native = location === 'native';
  }
  getFileName() { return this.file; }
  getScriptNameOrSourceURL() { return this.file; }
  getLineNumber() { return this.line; }
  getColumnNumber() { return this.column; }
  getFunctionName() { return this.name; }
  getMethodName() { return null; }
  getThis() { return undefined; }
  getFunction() { return undefined; }
  getTypeName() { return null; }
  getEvalOrigin() { return undefined; }
  isEval() { return false; }
  isNative() { return this.native; }
  isConstructor() { return false; }
  isToplevel() { return null; }
  toString() { return this.text; }
}

export function installErrorStack() {
  if (typeof Error.captureStackTrace === 'function') return;
  Error.stackTraceLimit = 10;
  Error.captureStackTrace = function captureStackTrace(target, constructorOpt) {
    if (target === null || !['object', 'function'].includes(typeof target)) {
      throw new TypeError('captureStackTrace requires an object');
    }
    let frames = String(new Error().stack || '').split('\n')
      .filter(line => /^\s*at /.test(line)).map(line => new CallSite(line)).slice(1);
    // QuickJS does not expose function identity; named constructor suppression
    // is best effort. Anonymous functions cannot be distinguished reliably.
    if (typeof constructorOpt === 'function') {
      const index = constructorOpt.name ? frames.findIndex(frame => frame.name === constructorOpt.name) : -1;
      frames = index < 0 ? [] : frames.slice(index + 1);
    }
    const limit = typeof Error.stackTraceLimit === 'number' ? Error.stackTraceLimit : 0;
    frames = frames.slice(0, Math.max(0, limit));
    let prepared = false;
    let value;
    Object.defineProperty(target, 'stack', {
      configurable: true, enumerable: false,
      get() {
        if (!prepared) {
          value = typeof Error.prepareStackTrace === 'function'
            ? Error.prepareStackTrace(target, frames)
            : Error.prototype.toString.call(target) + frames.map(frame => '\n    at ' + frame).join('');
          prepared = true;
        }
        return value;
      },
      set(replacement) { value = replacement; prepared = true; },
    });
  };
}
