import { Buffer } from './buffer.js';

export function escape(value) { return encodeURIComponent(String(value)); }
export function unescape(value) {
  const text = String(value);
  try { return decodeURIComponent(text); }
  catch {
    // Malformed escapes remain literal; malformed UTF-8 uses replacement chars.
    const bytes = [];
    for (let index = 0; index < text.length;) {
      if (text[index] === '%' && /^[0-9a-f]{2}$/i.test(text.slice(index + 1, index + 3))) {
        bytes.push(parseInt(text.slice(index + 1, index + 3), 16)); index += 3;
      } else {
        const character = String.fromCodePoint(text.codePointAt(index));
        bytes.push(...Buffer.from(character)); index += character.length;
      }
    }
    return Buffer.from(bytes).toString();
  }
}
export function parse(text, separator = '&', equals = '=', options = {}) {
  const result = Object.create(null);
  if (typeof text !== 'string' || !text) return result;
  const decode = options.decodeURIComponent || unescape;
  const limit = typeof options.maxKeys === 'number' ? options.maxKeys : 1000;
  const parts = text.split(separator || '&');
  for (const part of limit > 0 ? parts.slice(0, limit) : parts) {
    if (!part) continue;
    const at = part.indexOf(equals || '=');
    const decodePart = value => {
      value = value.replace(/\+/g, ' ');
      try { return decode(value); } catch { return unescape(value); }
    };
    const key = decodePart(at < 0 ? part : part.slice(0, at));
    const value = decodePart(at < 0 ? '' : part.slice(at + (equals || '=').length));
    if (!Object.hasOwn(result, key)) result[key] = value;
    else if (Array.isArray(result[key])) result[key].push(value);
    else result[key] = [result[key], value];
  }
  return result;
}
function scalar(value) {
  if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}
export function stringify(object, separator = '&', equals = '=', options = {}) {
  if (!object || typeof object !== 'object') return '';
  const encode = options.encodeURIComponent || escape, pairs = [];
  for (const key of Object.keys(object)) {
    const prefix = encode(key) + equals;
    for (const value of Array.isArray(object[key]) ? object[key] : [object[key]])
      pairs.push(prefix + encode(scalar(value)));
  }
  return pairs.join(separator);
}
export const decode = parse, encode = stringify;
export default {parse, stringify, escape, unescape, decode, encode};
