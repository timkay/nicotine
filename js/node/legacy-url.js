import * as querystring from './querystring.js';

// Node's legacy URL record is distinct from the WHATWG URL class. Keep null
// fields and relative paths: HTTP proxy packages inspect these properties.
export class Url {
  constructor() {
    for (const name of ['protocol', 'slashes', 'auth', 'host', 'port', 'hostname',
      'hash', 'search', 'query', 'pathname', 'path', 'href']) this[name] = null;
  }
  parse(input, parseQueryString = false, slashesDenoteHost = false) {
    if (typeof input !== 'string') throw new TypeError('URL must be a string');
    let rest = input.trim();
    const protocol = rest.match(/^[a-z][a-z0-9+.-]*:/i)?.[0];
    if (protocol) { this.protocol = protocol.toLowerCase(); rest = rest.slice(protocol.length); }
    if (rest.startsWith('//') && (protocol || slashesDenoteHost || /^\/\/[^/]*@/.test(rest))) {
      this.slashes = true;
      rest = rest.slice(2);
      const end = rest.search(/[/?#]/);
      let authority = end < 0 ? rest : rest.slice(0, end);
      rest = end < 0 ? '' : rest.slice(end);
      const at = authority.lastIndexOf('@');
      if (at >= 0) { this.auth = decodeURIComponent(authority.slice(0, at)); authority = authority.slice(at + 1); }
      const match = authority.match(/^(\[[^\]]+\]|[^:]*)(?::([0-9]*))?$/);
      if (!match) throw new TypeError('Invalid URL host');
      this.hostname = match[1].replace(/^\[|\]$/g, '').toLowerCase();
      this.port = match[2] || null;
      this.host = (match[1].startsWith('[') ? '[' + this.hostname + ']' : this.hostname) +
        (this.port ? ':' + this.port : '');
    }
    const hash = rest.indexOf('#');
    if (hash >= 0) { this.hash = rest.slice(hash); rest = rest.slice(0, hash); }
    const question = rest.indexOf('?');
    if (question >= 0) {
      this.search = rest.slice(question); this.query = rest.slice(question + 1); rest = rest.slice(0, question);
    }
    if (parseQueryString) { this.query = querystring.parse(this.query); }
    this.pathname = rest || (this.slashes && /^(https?|ftp|file):$/.test(this.protocol || '') ? '/' : null);
    this.path = this.pathname !== null || this.search !== null ? (this.pathname || '') + (this.search || '') : null;
    this.href = this.format();
    return this;
  }
  format() { return format(this); }
}
export function parse(input, parseQueryString = false, slashesDenoteHost = false) {
  return input instanceof Url ? input : new Url().parse(input, parseQueryString, slashesDenoteHost);
}
export function format(value) {
  if (typeof value === 'string') value = parse(value);
  let protocol = value.protocol || '';
  if (protocol && !protocol.endsWith(':')) protocol += ':';
  let host = value.host;
  if (host == null && value.hostname != null) {
    host = value.hostname.includes(':') ? '[' + value.hostname + ']' : value.hostname;
    if (value.port) host += ':' + value.port;
  }
  const auth = value.auth ? encodeURIComponent(value.auth).replace(/%3A/gi, ':') + '@' : '';
  const slashes = value.slashes || host != null && /^(https?|ftp|file):$/.test(protocol);
  let path = (value.pathname || '').replace(/\?/g, '%3F').replace(/#/g, '%23');
  if (slashes && path && !path.startsWith('/')) path = '/' + path;
  let search = value.search || (value.query && typeof value.query === 'object' ? querystring.stringify(value.query) : '');
  if (search && !search.startsWith('?')) search = '?' + search;
  let hash = value.hash || '';
  if (hash && !hash.startsWith('#')) hash = '#' + hash;
  return protocol + (slashes ? '//' : '') + auth + (host || '') + path + search.replace(/#/g, '%23') + hash;
}
