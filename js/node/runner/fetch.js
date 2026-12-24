// Fetch support for HTTP(S) requests, built on NodeBox's shared async sockets.
// Response bodies expose a pull-based stream. Request objects and streaming
// request bodies are not yet implemented.
import * as http from '../http-client.js';
import * as https from '../https-client.js';
import {createSecureContext} from '../tls.js';
import {Buffer} from '../buffer.js';
import {URL} from './modules/url.js';
import {byteStream} from '../web-stream.js';

export class Headers {
  constructor(init = {}) {
    this._values = new Map();
    if (init instanceof Headers) init = [...init];
    if (Array.isArray(init)) for (const [name, value] of init) this.append(name, value);
    else for (const [name, value] of Object.entries(init)) this.append(name, value);
  }
  append(name, value) {
    name = String(name).toLowerCase(); value = String(value).trim();
    if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(name) || /[\r\n]/.test(value)) throw new TypeError('Invalid header');
    this._values.set(name, this._values.has(name) ? this._values.get(name) + ', ' + value : value);
  }
  set(name, value) { this.delete(name); this.append(name, value); }
  get(name) { return this._values.get(String(name).toLowerCase()) ?? null; }
  has(name) { return this._values.has(String(name).toLowerCase()); }
  delete(name) { this._values.delete(String(name).toLowerCase()); }
  *[Symbol.iterator]() { yield* this._values; }
  entries() { return this[Symbol.iterator](); }
  keys() { return this._values.keys(); }
  values() { return this._values.values(); }
  forEach(callback, thisArg) { for (const [name, value] of this) callback.call(thisArg, value, name, this); }
}

function bodyStream(source) {
  let locked = false, canceled = false;
  const iterator = source[Symbol.asyncIterator]();
  const cancel = async () => {
    canceled = true;
    source.destroy();
    try { await iterator.return?.(); } catch { /* a pending read may observe the close */ }
  };
  const stream = {
    get locked() { return locked; },
    getReader() {
      if (locked) throw new TypeError('ReadableStream is locked');
      locked = true;
      let released = false;
      return {
        async read() {
          if (released) throw new TypeError('Reader has been released');
          if (canceled) return {done: true, value: undefined};
          try { return await iterator.next(); }
          catch (error) { if (canceled) return {done: true, value: undefined}; throw error; }
        },
        cancel,
        releaseLock() { released = true; locked = false; },
      };
    },
    cancel() { if (locked) return Promise.reject(new TypeError('ReadableStream is locked')); return cancel(); },
    async *[Symbol.asyncIterator]() {
      const reader = this.getReader();
      try { for (;;) { const part = await reader.read(); if (part.done) return; yield part.value; } }
      finally { reader.releaseLock(); }
    },
  };
  return stream;
}

export class Response {
  constructor(body, options = {}) {
    this.status = options.status ?? 200;
    this.statusText = options.statusText || '';
    this.headers = new Headers(options.headers);
    this.url = options.url || '';
    this.redirected = !!options.redirected;
    this.ok = this.status >= 200 && this.status <= 299;
    this.bodyUsed = false;
    if (body == null) this.body = null;
    else if (body.getReader && body[Symbol.asyncIterator]) this.body = body;
    else if (typeof body === 'string' || body instanceof ArrayBuffer || ArrayBuffer.isView(body)) this.body = byteStream(Buffer.from(body));
    else if (typeof body.stream === 'function') this.body = body.stream();
    else throw new TypeError('Unsupported Response body');
  }
  async arrayBuffer() {
    if (this.bodyUsed || this.body?.locked) throw new TypeError('Body has already been consumed');
    this.bodyUsed = true;
    const chunks = [];
    if (this.body) for await (const chunk of this.body) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }
  async text() { return Buffer.from(await this.arrayBuffer()).toString('utf8'); }
  async json() {
    let text;
    try { text = await this.text(); return JSON.parse(text); }
    catch (error) {
      if (globalThis.process?.env?.NODEBOX_FETCH_TRACE === '1')
        globalThis.console.error('fetch JSON failure:', error.name, 'body length', text?.length ?? 'unread');
      throw error;
    }
  }
}

export function fetch(input, options = {}) {
  if (options.redirect && !['follow', 'error', 'manual'].includes(options.redirect)) return Promise.reject(new TypeError('Invalid redirect mode'));
  let url;
  try { url = new URL(input); } catch (error) { return Promise.reject(error); }
  const method = String(options.method || 'GET').toUpperCase();
  if ((method === 'GET' || method === 'HEAD') && options.body != null) return Promise.reject(new TypeError('GET and HEAD requests cannot have a body'));
  if (options.body != null && typeof options.body !== 'string' && !(options.body instanceof ArrayBuffer) && !ArrayBuffer.isView(options.body))
    return Promise.reject(new TypeError('Unsupported fetch request body'));
  let headers;
  try { headers = new Headers(options.headers); } catch (error) { return Promise.reject(error); }
  if (typeof options.body === 'string' && !headers.has('content-type')) headers.set('content-type', 'text/plain;charset=UTF-8');
  if (options.body != null && !headers.has('content-length')) headers.set('content-length', String(Buffer.from(options.body).length));
  return perform(url, {...options, method, headers}, 0);
}

// Fetch always uses the platform's default trust settings. Reuse those
// settings while each connection validates its own peer and hostname.
const defaultTLS = createSecureContext();

function perform(url, options, redirects) {
  return new Promise((resolve, reject) => {
    if (!['http:', 'https:'].includes(url.protocol)) { reject(new TypeError('Unsupported fetch protocol')); return; }
    const signal = options.signal;
    if (signal?.aborted) { reject(signal.reason); return; }
    let request, settled = false;
    const abort = () => { request?.destroy(); if (!settled) { settled = true; reject(signal.reason); } };
    const cleanup = () => signal?.removeEventListener('abort', abort);
    try {
      request = (url.protocol === 'https:' ? https : http).request(url.href, {
        method: options.method, headers: Object.fromEntries(options.headers),
        ...(url.protocol === 'https:' ? {secureContext: defaultTLS} : {}),
      }, response => {
        const status = response.statusCode, location = response.headers.location;
        if (globalThis.process?.env?.NODEBOX_FETCH_TRACE === '1')
          globalThis.console.error('fetch response:', options.method, url.protocol,
            url.hostname === 'api2.cursor.sh' ? 'backend' : 'other',
            url.pathname === '/api' ? 'api' : url.pathname.startsWith('/api/') ? 'api-subpath' : 'other-path', status,
            'encoding', response.headers['content-encoding'] || 'identity');
        if ([301, 302, 303, 307, 308].includes(status) && location && options.redirect !== 'manual') {
          response.resume();
          if (options.redirect === 'error' || redirects >= 20) { cleanup(); settled = true; reject(new TypeError('Fetch redirect failed')); return; }
          let next;
          try { next = new URL(location, url); } catch (error) { cleanup(); settled = true; reject(error); return; }
          const headers = new Headers(options.headers);
          if (next.protocol !== url.protocol || next.host !== url.host) {
            for (const name of ['authorization', 'proxy-authorization', 'cookie', 'cookie2']) headers.delete(name);
          }
          const changeMethod = status === 303 && options.method !== 'HEAD' || [301, 302].includes(status) && options.method === 'POST';
          if (changeMethod) for (const name of ['content-type', 'content-length', 'content-encoding', 'content-language', 'content-location']) headers.delete(name);
          cleanup(); settled = true;
          resolve(perform(next, {...options, headers, method: changeMethod ? 'GET' : options.method, body: changeMethod ? undefined : options.body}, redirects + 1));
          return;
        }
        response.once('end', cleanup);
        response.once('close', cleanup);
        settled = true;
        resolve(new Response(bodyStream(response), {status, statusText: response.statusMessage, headers: response.headers, url: url.href, redirected: redirects > 0}));
      });
      request.on('error', error => {
        if (globalThis.process?.env?.NODEBOX_FETCH_TRACE === '1')
          globalThis.console.error('fetch error:', options.method, url.protocol, url.hostname === 'api2.cursor.sh' ? 'backend' : 'other',
            url.pathname === '/api' ? 'api' : url.pathname.startsWith('/api/') ? 'api-subpath' : 'other-path',
            typeof options.body, options.body?.length ?? 0, error.name, error.code || '',
            'response', request.res?.statusCode ?? 'none', 'complete', request.res?.complete ?? false,
            'length', request.res?.headers?.['content-length'] ?? 'none', 'transfer', request.res?.headers?.['transfer-encoding'] ?? 'none',
            ['TLS connection ended without close_notify', 'TLS', 'TCP', 'certificate', 'handshake', 'socket', 'closed', 'aborted', 'timeout', 'connect', 'invalid'].filter(term => String(error.message).toLowerCase().includes(term.toLowerCase())).join(','));
        cleanup(); if (!settled) { settled = true; reject(error); }
      });
      signal?.addEventListener('abort', abort, {once: true});
      request.end(options.body);
    } catch (error) { cleanup(); if (!settled) { settled = true; reject(error); } }
  });
}
