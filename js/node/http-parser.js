import { Buffer } from './buffer.js';
import { NodeError } from './errors.js';
import { latin1 } from '../latin1.js';

export { latin1 };

const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
export const maxHeaderSize = 65536;
export function headerBytes(text) { return Uint8Array.from(text, character => character.charCodeAt(0)); }
export function invalid(message) { return new NodeError('HPE_INVALID_MESSAGE', message); }
export function validateHeader(name, value) {
  if (!TOKEN.test(name)) throw invalid('Invalid HTTP header name');
  if (typeof value === 'undefined' || /[^\t\x20-\x7e\x80-\xff]/.test(String(value)))
    throw invalid('Invalid HTTP header value');
}

function fields(lines) {
  const headers = Object.create(null), rawHeaders = [];
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon < 1) throw invalid('Malformed HTTP header');
    const name = line.slice(0, colon), value = line.slice(colon + 1).trim();
    validateHeader(name, value);
    const key = name.toLowerCase();
    if (key === 'content-length' && key in headers) throw invalid('Repeated Content-Length');
    rawHeaders.push(name, value);
    if (key === 'set-cookie') (headers[key] ||= []).push(value);
    else headers[key] = key in headers ? headers[key] + ', ' + value : value;
  }
  return {headers, rawHeaders};
}

export function framing(headers) {
  const length = headers['content-length'], transfer = headers['transfer-encoding'];
  if (length !== undefined && transfer !== undefined) throw invalid('Conflicting HTTP body framing');
  if (transfer !== undefined && transfer.toLowerCase() !== 'chunked') throw invalid('Unsupported Transfer-Encoding');
  if (length !== undefined && (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length))))
    throw invalid('Invalid Content-Length');
  return {chunked: transfer !== undefined, length: length === undefined ? null : Number(length)};
}

// One HTTP message per connection. Both sides advertise Connection: close;
// this parser never reinterprets unconsumed body bytes as another request.
export class HTTPParser {
  constructor({response = false, method, onHead, onData, onEnd, onUpgrade, limit = maxHeaderSize}) {
    Object.assign(this, {response, method, onHead, onData, onEnd, onUpgrade, limit});
    this.pending = Buffer.alloc(0);
    this.phase = 'head';
  }
  feed(bytes) {
    if (this.done) return;
    this.pending = this.pending.length ? Buffer.concat([this.pending, bytes]) : Buffer.from(bytes);
    this.pump();
  }
  line(limit) {
    for (let i = 0; i + 1 < this.pending.length; i++) {
      if (this.pending[i] === 13 && this.pending[i + 1] === 10) {
        if (i > limit) throw invalid('HTTP line is too long');
        const line = latin1(this.pending.subarray(0, i));
        this.pending = this.pending.subarray(i + 2);
        return line;
      }
    }
    if (this.pending.length > limit) throw invalid('HTTP line is too long');
    return null;
  }
  pump() {
    if (this.pumping || this.done) return;
    this.pumping = true;
    try {
      while (!this.paused && !this.done) {
        if (this.phase === 'head' || this.phase === 'trailers') {
          this.lines ||= []; this.headerBytes ||= 0;
          const line = this.line(this.limit - this.headerBytes);
          if (line === null) return;
          this.headerBytes += line.length + 2;
          if (this.headerBytes > this.limit) throw invalid('HTTP headers are too large');
          if (line) { this.lines.push(line); continue; }
          const lines = this.lines; this.lines = []; this.headerBytes = 0;
          if (this.phase === 'trailers') {
            const trailer = fields(lines);
            if ('content-length' in trailer.headers || 'transfer-encoding' in trailer.headers)
              throw invalid('Framing header in HTTP trailers');
            this.finish(trailer); continue;
          }
          const first = lines.shift() || '';
          const match = this.response ? first.match(/^HTTP\/(1\.[01]) (\d{3})(?: ([\x20-\xff]*))?$/)
            : first.match(/^([^ ]+) ([^\x00-\x20\x7f]+) HTTP\/(1\.[01])$/);
          if (!match || (!this.response && !TOKEN.test(match[1]))) throw invalid('Invalid HTTP start line');
          const head = fields(lines), body = framing(head.headers);
          Object.assign(head, this.response ? {httpVersion: match[1], statusCode: Number(match[2]), statusMessage: match[3] || ''}
            : {httpVersion: match[3], method: match[1], url: match[2]});
          if (this.response && head.statusCode < 200 && head.statusCode !== 101) {
            this.onHead(head, true); continue;
          }
          this.remaining = body.length;
          this.phase = body.chunked ? 'chunk-size' : 'body';
          if (this.response && (this.method === 'HEAD' || [204, 304].includes(head.statusCode))) { this.remaining = 0; this.phase = 'body'; }
          else if (!this.response && !body.chunked && body.length === null) this.remaining = 0;
          const upgrade = this.onHead(head, false);
          if (upgrade === 'upgrade' || upgrade === 'connect') {
            const remaining = this.pending;
            this.pending = Buffer.alloc(0);
            this.done = true;
            this.onUpgrade?.(upgrade, remaining);
            return;
          }
          if (this.remaining === 0 && this.phase === 'body') this.finish();
          continue;
        }
        if (this.phase === 'chunk-size') {
          const line = this.line(1024);
          if (line === null) return;
          const size = line.split(';')[0];
          if (!/^[0-9a-f]+$/i.test(size) || !Number.isSafeInteger(parseInt(size, 16))) throw invalid('Invalid HTTP chunk size');
          this.remaining = parseInt(size, 16);
          this.phase = this.remaining ? 'chunk-data' : 'trailers';
          continue;
        }
        if (this.phase === 'chunk-crlf') {
          if (this.pending.length < 2) return;
          if (this.pending[0] !== 13 || this.pending[1] !== 10) throw invalid('Missing HTTP chunk CRLF');
          this.pending = this.pending.subarray(2); this.phase = 'chunk-size'; continue;
        }
        if (!this.pending.length) return;
        const count = this.remaining === null ? this.pending.length : Math.min(this.pending.length, this.remaining);
        const bytes = this.pending.subarray(0, count); this.pending = this.pending.subarray(count);
        if (this.remaining !== null) this.remaining -= count;
        const more = this.onData(bytes);
        if (this.remaining === 0) {
          if (this.phase === 'chunk-data') this.phase = 'chunk-crlf';
          else this.finish();
        }
        if (more === false) this.paused = true;
      }
    } finally { this.pumping = false; }
  }
  resume() { this.paused = false; this.pump(); }
  finish(trailers = {headers: {}, rawHeaders: []}) {
    this.extraBytes = this.pending.length !== 0;
    this.done = true; this.pending = Buffer.alloc(0); this.onEnd(trailers);
  }
  eof() {
    if (this.done) return;
    if (this.phase === 'body' && this.remaining === null) this.finish();
    else throw new NodeError('ECONNRESET', 'HTTP connection closed before the message completed');
  }
}
