import { joinBytes } from '../../bytes.js';

const RESPONSE_LIMIT = 64 * 1024 * 1024;
const HEADER_LIMIT = 65536;

// TLS authenticates each read. HTTP framing tells us when the message is
// complete, without requiring the server to send an additional close_notify.
// Only a body delimited by connection closure needs authenticated TLS EOF.
class ResponseInput {
  constructor(socket) {
    this.socket = socket;
    this.buffer = new Uint8Array();
    this.offset = 0;
    this.received = 0;
  }

  fill() {
    if (this.offset < this.buffer.length) return true;
    this.buffer = this.socket.read();
    this.offset = 0;
    this.received += this.buffer.length;
    if (this.received > RESPONSE_LIMIT) throw Error('HTTP response exceeds 64 MiB');
    return this.buffer.length > 0;
  }

  line(limit = 8192) {
    let text = '';
    for (;;) {
      if (!this.fill()) throw Error('Truncated HTTP line');
      const byte = this.buffer[this.offset++];
      if (byte === 10) {
        if (!text.endsWith('\r')) throw Error('HTTP line must end with CRLF');
        return text.slice(0, -1);
      }
      text += String.fromCharCode(byte);
      if (text.length > limit) throw Error('Excessive HTTP line');
    }
  }

  take(length) {
    const parts = [];
    while (length > 0) {
      if (!this.fill()) throw Error('Truncated HTTP body');
      const count = Math.min(length, this.buffer.length - this.offset);
      parts.push(this.buffer.subarray(this.offset, this.offset + count));
      this.offset += count;
      length -= count;
    }
    return joinBytes(parts);
  }

  toEOF() {
    const parts = [];
    while (this.fill()) {
      parts.push(this.buffer.subarray(this.offset));
      this.offset = this.buffer.length;
    }
    return joinBytes(parts);
  }
}

function field(line) {
  const match = line.match(/^([!#$%&'*+.^_`|~\dA-Za-z-]+):[ \t]*(.*)$/);
  if (!match || /[\x00-\x08\x0a-\x1f\x7f]/.test(match[2])) throw Error('Invalid HTTP header');
  return [match[1].toLowerCase(), match[2].trim()];
}

function chunkedBody(input) {
  const parts = [];
  let length = 0;
  for (;;) {
    const size = input.line().split(';', 1)[0];
    if (!/^[\da-f]+$/i.test(size)) throw Error('Invalid HTTP chunk size');
    const count = parseInt(size, 16);
    length += count;
    if (!Number.isSafeInteger(count) || length > RESPONSE_LIMIT) throw Error('HTTP body exceeds 64 MiB');
    if (count === 0) break;
    parts.push(input.take(count));
    if (input.line(1) !== '') throw Error('Invalid HTTP chunk ending');
  }
  // The final blank line is required even when there are no trailer fields.
  let trailerLength = 0;
  for (;;) {
    const line = input.line();
    trailerLength += line.length + 2;
    if (trailerLength > HEADER_LIMIT) throw Error('Excessive HTTP trailers');
    if (!line) return joinBytes(parts);
    const [name] = field(line);
    if (name === 'content-length' || name === 'transfer-encoding')
      throw Error('HTTP trailers cannot change message framing');
  }
}

export function readResponse(socket, {head = false} = {}) {
  const input = new ResponseInput(socket);
  let status, headers, headerLength = 0;
  do {
    const line = input.line();
    headerLength += line.length + 2;
    const match = line.match(/^HTTP\/1\.[01] (\d{3})(?: |$)/);
    if (!match) throw Error('Invalid HTTP status');
    status = Number(match[1]);
    headers = Object.create(null);
    for (;;) {
      const line = input.line();
      headerLength += line.length + 2;
      if (headerLength > HEADER_LIMIT) throw Error('Excessive HTTP headers');
      if (!line) break;
      const [name, value] = field(line);
      if ((name === 'content-length' || name === 'transfer-encoding') && headers[name] !== undefined)
        throw Error('Duplicate HTTP framing header');
      headers[name] = value;
    }
    if (status === 101) throw Error('HTTP protocol switching is unsupported');
  } while (status >= 100 && status < 200);

  const transfer = headers['transfer-encoding'], length = headers['content-length'];
  if (transfer !== undefined && length !== undefined) throw Error('Conflicting HTTP framing headers');
  let body;
  if (head || status === 204 || status === 304) body = new Uint8Array();
  else if (transfer !== undefined) {
    if (transfer.toLowerCase() !== 'chunked') throw Error('Unsupported transfer encoding');
    body = chunkedBody(input);
  } else if (length !== undefined) {
    if (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)) || Number(length) > RESPONSE_LIMIT)
      throw Error('Invalid or excessive HTTP content length');
    body = input.take(Number(length));
  } else body = input.toEOF();
  if (input.offset < input.buffer.length) throw Error('Unexpected data after HTTP response');
  return {status, headers, body};
}
