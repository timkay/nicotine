import { unescape } from './querystring.js';
const encode = value => encodeURIComponent(value).replace(/[!'()~]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase()).replace(/%20/g, '+');
const decode = value => unescape(value.replace(/\+/g, ' '));

export class URLSearchParams {
  constructor(init = '') {
    this._pairs = [];
    if (typeof init === 'string') {
      for (const field of init.replace(/^\?/, '').split('&')) {
        if (!field) continue;
        const equals = field.indexOf('=');
        this.append(decode(equals < 0 ? field : field.slice(0, equals)), decode(equals < 0 ? '' : field.slice(equals + 1)));
      }
    } else if (init != null && typeof init[Symbol.iterator] === 'function') {
      for (const pair of init) {
        const values = Array.from(pair);
        if (values.length !== 2) throw new TypeError('Expected a name/value pair');
        this.append(values[0], values[1]);
      }
    } else if (init != null) {
      for (const [name, value] of Object.entries(init)) this.append(name, value);
    }
  }
  get size() { return this._pairs.length; }
  append(name, value) { this._pairs.push([String(name), String(value)]); this._onChange?.(); }
  delete(name, value) {
    name = String(name);
    this._pairs = this._pairs.filter(pair => pair[0] !== name || (value !== undefined && pair[1] !== String(value)));
    this._onChange?.();
  }
  get(name) { return this._pairs.find(pair => pair[0] === String(name))?.[1] ?? null; }
  getAll(name) { return this._pairs.filter(pair => pair[0] === String(name)).map(pair => pair[1]); }
  has(name, value) { return this._pairs.some(pair => pair[0] === String(name) && (value === undefined || pair[1] === String(value))); }
  set(name, value) {
    name = String(name); value = String(value);
    const first = this._pairs.findIndex(pair => pair[0] === name);
    if (first < 0) this.append(name, value);
    else { this._pairs[first][1] = value; this._pairs = this._pairs.filter((pair, index) => index <= first || pair[0] !== name); this._onChange?.(); }
  }
  sort() { this._pairs.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0); this._onChange?.(); }
  *entries() { for (let index = 0; index < this._pairs.length; index++) yield [...this._pairs[index]]; }
  *keys() { for (const [name] of this.entries()) yield name; }
  *values() { for (const [, value] of this.entries()) yield value; }
  [Symbol.iterator]() { return this.entries(); }
  forEach(callback, thisArg) { for (const [name, value] of this.entries()) callback.call(thisArg, value, name, this); }
  toString() { return this._pairs.map(([name, value]) => encode(name) + '=' + encode(value)).join('&'); }
  get [Symbol.toStringTag]() { return 'URLSearchParams'; }
}
