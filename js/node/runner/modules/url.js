import { URLSearchParams } from '../../url-search-params.js';
export { URLSearchParams };
import { Url, parse, format } from '../../legacy-url.js';
export { Url, parse, format };
import { NodeError } from '../../errors.js';
import { fileURLToPath, pathToFileURL as fileURLString } from '../paths.js';
import { resolve as resolvePath } from './path.js';
import { register } from '../registry.js';

export { fileURLToPath };
export function pathToFileURL(path) {
  let resolved = resolvePath(path);
  // Node restores a trailing separator removed by path.resolve.
  const windows = nicotine.platform === 'windows';
  const trailing = path.endsWith('/') || (windows && path.endsWith('\\'));
  if (trailing && !resolved.endsWith(windows ? '\\' : '/')) resolved += '/';
  return new URL(fileURLString(resolved));
}

function resolveURL(input, base) {
  const value = String(input);
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) return value;
  if (base === undefined) throw new NodeError('ERR_INVALID_URL', value);
  const parent = String(base && base.href ? base.href : base);
  if (value.startsWith('//')) return parent.slice(0, parent.indexOf(':') + 1) + value;
  const root = parent.match(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*/)?.[0];
  if (!root) throw new NodeError('ERR_INVALID_URL', value);
  if (value.startsWith('/')) return root + value;
  const directory = parent.split(/[?#]/)[0];
  const slash = directory.lastIndexOf('/');
  const prefix = slash >= root.length ? directory.slice(0, slash + 1) : root + '/';
  return prefix + value;
}

export class URL {
  static canParse(input, base) {
    if (arguments.length === 0) throw new TypeError('URL.canParse requires an argument');
    try { new URL(input, base); return true; } catch { return false; }
  }
  static parse(input, base) {
    if (arguments.length === 0) throw new TypeError('URL.parse requires an argument');
    try { return new URL(input, base); } catch { return null; }
  }
  constructor(input, base) {
    const href = resolveURL(input, base);
    const match = href.match(/^([a-zA-Z][a-zA-Z0-9+.-]*:)(\/\/([^/?#]*))?([^?#]*)(\?[^#]*)?(#.*)?$/);
    if (!match) throw new NodeError('ERR_INVALID_URL', String(input));
    if (/^https?:$/i.test(match[1]) && (!match[2] || !match[3] || /\s/.test(match[3])))
      throw new NodeError('ERR_INVALID_URL', String(input));
    this.href = href;
    this.protocol = match[1].toLowerCase();
    const authority = match[3] || '';
    const separator = authority.lastIndexOf('@');
    const credentials = separator < 0 ? '' : authority.slice(0, separator);
    const password = credentials.indexOf(':');
    this.username = password < 0 ? credentials : credentials.slice(0, password);
    this.password = password < 0 ? '' : credentials.slice(password + 1);
    const host = (separator < 0 ? authority : authority.slice(separator + 1)).toLowerCase();
    const colon = host.lastIndexOf(':');
    const numericPort = colon > 0 && /^\d+$/.test(host.slice(colon + 1));
    this.hostname = numericPort ? host.slice(0, colon) : host;
    this.port = numericPort ? host.slice(colon + 1) : '';
    this.host = host;
    this.pathname = match[4] || (match[2] ? '/' : '');
    this._search = match[5] || '';
    this.hash = match[6] || '';
    this._searchParams = new URLSearchParams(this._search);
    this._searchParams._onChange = () => {
      const query = this._searchParams.toString();
      this.search = query ? '?' + query : '';
    };
  }
  get protocol() { return this._protocol; }
  set protocol(value) {
    const protocol = String(value).replace(/:$/, '').toLowerCase();
    if (!/^[a-z][a-z0-9+.-]*$/.test(protocol)) return;
    this._protocol = protocol + ':';
    if (this.href) this.href = this.href.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:/, this._protocol);
  }
  get searchParams() { return this._searchParams; }
  get search() { return this._search; }
  set search(value) {
    const text = String(value);
    this._search = text && text !== '?' ? (text.startsWith('?') ? text : '?' + text) : '';
    if (this._searchParams) this._searchParams._pairs = new URLSearchParams(this._search)._pairs;
    if (this.href) {
      const hash = this.href.indexOf('#');
      const head = hash < 0 ? this.href : this.href.slice(0, hash);
      const fragment = hash < 0 ? '' : this.href.slice(hash);
      this.href = head.split('?')[0] + this._search + fragment;
    }
  }
  get origin() { return ['http:', 'https:', 'ftp:'].includes(this.protocol) ? this.protocol + '//' + this.host : 'null'; }
  toString() { return this.href; }
  toJSON() { return this.href; }
}

export function parseHTTP(input) {
  const url = input instanceof URL ? input : new URL(input);
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new NodeError('ERR_INVALID_PROTOCOL', url.protocol || String(input));
  return {
    protocol: url.protocol, hostname: url.hostname,
    port: url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80,
    path: (url.pathname || '/') + url.search,
  };
}

const api = {URLSearchParams, Url, parse, format, URL, fileURLToPath, pathToFileURL, parseHTTP};
export default api;
register('url', api);
