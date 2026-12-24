export const types = {
  isDate(value) {
    try { Date.prototype.getTime.call(value); return true; }
    catch { return false; }
  },
};

import { Buffer } from './buffer.js';
import { colors, styleText } from './text-style.js';
import { TextEncoder, TextDecoder } from './text-codec.js';
export { styleText };
export { TextEncoder, TextDecoder };

export function inspect(value, options = {}) {
  const depth = typeof options === 'number' || options === null ? options
    : options.depth === undefined ? 2 : options.depth;
  return inspectValue(value, depth === null ? Infinity : depth, new Set(), !!options?.colors);
}

function inspectValue(value, depth, seen, colored) {
  const style = (text, type) => {
    const color = colored && inspect.colors[inspect.styles[type]];
    return color ? '\x1b[' + color[0] + 'm' + text + '\x1b[' + color[1] + 'm' : text;
  };
  if (value === null) return style('null', 'null');
  if (value === undefined) return style('undefined', 'undefined');
  const type = typeof value;
  if (type === 'string') return style("'" + value.replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'", type);
  if (type === 'number' || type === 'boolean') return style(String(value), type);
  if (type === 'bigint') return style(value + 'n', type);
  if (type === 'symbol') return style(value.toString(), type);
  if (type === 'function') return style('[Function' + (value.name ? ': ' + value.name : '') + ']', 'special');
  if (Buffer.isBuffer(value)) return 'Buffer(' + value.length + ') [' + Array.from(value).join(', ') + ']';
  if (typeof value !== 'object') return String(value);
  if (seen.has(value)) return style('[Circular]', 'special');
  if (depth < 0) return style(Array.isArray(value) ? '[Array]' : '[Object]', 'special');
  seen.add(value);
  const render = item => inspectValue(item, depth - 1, seen, colored);
  const result = Array.isArray(value)
    ? '[ ' + value.map(render).join(', ') + ' ]'
    : '{ ' + Object.keys(value).map(key => key + ': ' + render(value[key])).join(', ') + ' }';
  seen.delete(value);
  return result;
}

export function format(first, ...rest) {
  return formatWithOptions({}, first, ...rest);
}

export function formatWithOptions(options, first, ...rest) {
  if (arguments.length === 1) return '';
  if (typeof first !== 'string') return [first, ...rest].map(value => inspect(value, options)).join(' ');
  let index = 0;
  const text = first.replace(/%[sdifoO%]/g, token => {
    if (token === '%%') return '%';
    if (index >= rest.length) return token;
    const value = rest[index++];
    if (token === '%s') return String(value);
    if (token === '%d' || token === '%i' || token === '%f') return String(Number(value));
    return inspect(value, options);
  });
  const tail = rest.slice(index).map(value => typeof value === 'string' ? value : inspect(value, options));
  return [text, ...tail].filter(part => part !== '').join(' ');
}

export function inherits(constructor, parent) {
  if (typeof constructor !== 'function' || typeof parent !== 'function' || !parent.prototype)
    throw new TypeError('inherits requires two constructors');
  constructor.super_ = parent;
  Object.setPrototypeOf(constructor.prototype, parent.prototype);
}

export function promisify(original) {
  if (typeof original !== 'function') throw new TypeError('promisify requires a function');
  const custom = original[promisify.custom];
  if (custom !== undefined) {
    if (typeof custom !== 'function') throw new TypeError('Custom promisify must be a function');
    return custom;
  }
  function promised(...args) {
    return new Promise((resolve, reject) => {
      original.call(this, ...args, (error, value) => error ? reject(error) : resolve(value));
    });
  }
  Object.defineProperty(promised, promisify.custom, {value: promised});
  return promised;
}
promisify.custom = Symbol.for('nodejs.util.promisify.custom');
inspect.custom = Symbol.for('nodejs.util.inspect.custom');
inspect.colors = colors;
inspect.styles = Object.assign(Object.create(null), {
  special: 'cyan', number: 'yellow', bigint: 'yellow', boolean: 'yellow',
  undefined: 'grey', null: 'bold', string: 'green', symbol: 'green',
  date: 'magenta', regexp: 'red', module: 'underline',
});

export function deprecate(original, message, code) {
  let warned = false;
  function deprecated(...args) {
    if (!warned && !globalThis.process?.noDeprecation) {
      warned = true;
      if (globalThis.process?.emitWarning) process.emitWarning(message, 'DeprecationWarning', code);
      else console.warn('DeprecationWarning: ' + message);
    }
    if (new.target) return Reflect.construct(original, args, new.target);
    return original.apply(this, args);
  }
  Object.setPrototypeOf(deprecated, original);
  deprecated.prototype = original.prototype;
  return deprecated;
}

const debugFunctions = new Map();
export function debuglog(section, callback) {
  section = String(section).toUpperCase();
  if (!debugFunctions.has(section)) {
    const patterns = String(globalThis.process?.env?.NODE_DEBUG || '').split(/[\s,]+/).filter(Boolean);
    const matches = pattern => new RegExp('^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i').test(section);
    const enabled = patterns.some(pattern => !pattern.startsWith('-') && matches(pattern)) &&
      !patterns.some(pattern => pattern.startsWith('-') && matches(pattern.slice(1)));
    const logger = (...args) => { if (enabled) console.error(section + ' ' + process.pid + ': ' + format(...args)); };
    logger.enabled = enabled;
    debugFunctions.set(section, logger);
  }
  const logger = debugFunctions.get(section);
  if (callback) callback(logger);
  return logger;
}
export const debug = debuglog;

export function _extend(target, source) {
  if (source && typeof source === 'object')
    for (const key of Object.keys(source)) target[key] = source[key];
  return target;
}

const api = {types, debuglog, debug, _extend, inspect, format, formatWithOptions, deprecate, inherits, promisify, styleText, TextEncoder, TextDecoder};
export default api;
