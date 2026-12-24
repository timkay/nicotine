import { asBytes, textFrom } from './data.js';
import { byteStream } from './web-stream.js';

const contents = new WeakMap();
function mimeType(value) {
  const text = String(value || '');
  return /^[\x20-\x7e]*$/.test(text) ? text.toLowerCase() : '';
}
function integer(value) {
  const number = Number(value);
  return Number.isNaN(number) ? 0 : Math.trunc(number);
}

export class Blob {
  constructor(sources = [], options = {}) {
    if (!Array.isArray(sources)) throw new TypeError('Blob sources must be an array');
    const ending = options.endings || 'transparent';
    if (!['transparent', 'native'].includes(ending)) throw new TypeError('Invalid line ending mode');
    const chunks = sources.map(source => {
      if (source instanceof Blob) return contents.get(source);
      if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) return asBytes(source);
      let text = String(source);
      if (ending === 'native') text = text.replace(/\r\n|\r|\n/g, nicotine.platform === 'windows' ? '\r\n' : '\n');
      return new TextEncoder().encode(text);
    });
    const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    contents.set(this, bytes);
    Object.defineProperties(this, {size: {value: size, enumerable: true}, type: {value: mimeType(options.type), enumerable: true}});
  }
  async arrayBuffer() { return contents.get(this).slice().buffer; }
  async bytes() { return contents.get(this).slice(); }
  async text() { return textFrom(contents.get(this)); }
  stream() { return byteStream(contents.get(this).slice()); }
  slice(start = 0, end = this.size, type = '') {
    const bound = value => value < 0 ? Math.max(this.size + value, 0) : Math.min(value, this.size);
    const first = bound(integer(start)), last = Math.max(first, bound(integer(end)));
    return new Blob([contents.get(this).subarray(first, last)], {type});
  }
  get [Symbol.toStringTag]() { return 'Blob'; }
}

export class File extends Blob {
  constructor(sources, name, options = {}) {
    if (arguments.length < 2) throw new TypeError('File requires sources and a name');
    super(sources, options);
    const modified = options.lastModified === undefined ? Date.now() : Number(options.lastModified);
    Object.defineProperties(this, {
      name: {value: String(name), enumerable: true},
      lastModified: {value: Number.isNaN(modified) ? 0 : modified, enumerable: true},
    });
  }
  get [Symbol.toStringTag]() { return 'File'; }
}
